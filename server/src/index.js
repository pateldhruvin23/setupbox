'use strict';
require('dotenv').config();
const express = require('express');
const http = require('http');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { createStore, code } = require('./store');
const { computeSchedule, nextStartForShow, reminderDue, parseScheduleTime, liveBroadcast } = require('./schedule');
const tz = require('./timezone');
const {
  CATEGORIES, CATCHUP_DAYS, normalizeCategory, normalizeProgramming,
  settingsOf: programmingSettingsOf, generateDayProgrammes, startOfDay, addDays,
} = require('./programming');
const { guideProgrammes, channelMode } = require('./guide');
const { parseVoiceIntent, VOICE_SUGGESTIONS } = require('./voice');
const { youtubeId, parsePlaylistId, parseIsoDuration, parseChannelInput } = require('./youtube');
const {
  SOURCE_TYPES, normalizeSourceType, normalizeMediaType,
  resolveShowSource, titleFromSourceUrl,
} = require('./sources');
const { emailProvider, emailConfigured, sendLinkEmail: sendProviderLinkEmail, sendPlainEmail } = require('./email');
const {
  normalizeFollowSettings, fetchLatestUploads, createSyncEngine, syncIntervalMinutes,
} = require('./ytSync');
const { resolveYoutubeChannel } = require('./ytResolve');
const { createPushSender, normalizeNotificationPrefs } = require('./push');
const { createAdminV8 } = require('./adminV8');
const { createAdminV9 } = require('./adminV9');
const v9 = require('./v9');
const v10 = require('./v10');
const { createAiV10 } = require('./aiV10');
const v105 = require('./v105');
const { createAiV101 } = require('./aiV101');
const { createV109 } = require('./v109routes');
const { createVideoUpload } = require('./videoUpload');
const { createVersions } = require('./versions');
const { createFinance } = require('./finance');
const { createPackages } = require('./packages');
const { createRemoteAccess } = require('./v1010routes');
const { createAiTeam } = require('./aiTeamRoutes');
const { makeOriginChecker, CORS_OPTIONS } = require('./cors');
const { deviceLabel } = require('./v8');
const dbSaver = require('./dbSaver');
const mediaRefs = require('./mediaRefs');
const mediaStorage = require('./mediaStorage');
const security = require('./security');
const { migrateDbImagesToR2 } = require('./r2Migrate');
const { createR2UsageTracker } = require('./r2Usage');
const { hostingInfo } = require('./hosting');
const episodeSort = require('./episodeSort');
const perf = require('./perf');
const v1146 = require('./v1146');
const { flowSummary, isSeriesChannel } = require('./seriesFlow');
const VERSION = '11.4.9';
const LEGAL_UPDATED = '30 December 2026';
const contactEmail = () => String(process.env.CONTACT_EMAIL || process.env.SUPPORT_EMAIL || '').trim();
const v81 = require('./v81');
const v112 = require('./v112');
const { EVENT_TYPES, aggregateAnalytics, channelStats, clampDays } = require('./analytics');
const { showThumbnail, buildShareMetaHtml, buildOgSvg } = require('./share');
const {
  PERMISSION_DEFS, PERMISSION_KEYS, PRESETS, normalizePermissions,
  isSuperAdmin, isEmployee, isStaff, effectivePermissions, hasPermission, isManager, staffRoleLabel,
} = require('./permissions');

const PORT = process.env.PORT || 4000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-only-change-me';
const store = createStore();
const pushSender = createPushSender({ store });
/** Fire-and-forget push; failures never break the request that triggered it. */
const sendPushToUsers = (userIds, payload, prefKey, channelId = null) =>
  pushSender.sendPushToUsers(userIds, payload, prefKey, channelId)
    .catch((e) => { console.error('[push]', e.message); return null; });

const app = express();
app.disable('x-powered-by'); // hide version/framework headers
// Behind Lightsail/Vercel proxies: trust ONE proxy hop so req.ip is the
// real client IP for rate limiting (not the proxy, not spoofable chains).
// v11.4.6 load-balancer readiness: TRUST_PROXY hops (default 1 =
// Lightsail/Vercel edge). Set 0 when directly exposed, 2 behind
// Cloudflare + Lightsail. Never 'true' (spoofable X-Forwarded-For).
app.set('trust proxy', (() => { const n = Number(process.env.TRUST_PROXY);
  return Number.isInteger(n) && n >= 0 && n <= 3 ? n : 1; })());
app.use(security.securityHeaders());
/* v11.4.5 performance: gzip big JSON (EPG/store) + short in-memory
 * cache for hot reads. Cache keys include the user id; any successful
 * mutation clears it so edits appear immediately (TTL = backstop).
 * PERF_CACHE=0 disables. Presence/analytics/auth beats are excluded
 * from invalidation or the cache would never survive a minute. */
app.use(perf.gzipJson());
app.use(v1146.endpointTiming); // v11.4.6 slow endpoint report (memory only)
const perfCache = perf.createTtlCache();
const perfTtls = perf.cacheTtls();
const PERF_NO_INVALIDATE = ['/api/presence', '/api/analytics', '/api/auth/',
  '/api/media/r2-views', '/api/live-score/', '/api/cricket/'];
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS'
    && !PERF_NO_INVALIDATE.some((prefix) => req.originalUrl.startsWith(prefix))) {
    res.on('finish', () => { if (res.statusCode < 400) perfCache.invalidate(); });
  }
  return next();
});
// CLIENT_ORIGIN can be one URL or comma-separated list
// (e.g. https://setupbox-eight.vercel.app,http://localhost:5173).
// v8.0.1: www twins + this project's Vercel preview deployments are
// allowed too — otherwise the browser blocks admin with the opaque
// "Failed to fetch" when opened from those origins.
const isOriginAllowed = makeOriginChecker(process.env);
const corsOrigin = (origin, callback) => callback(null, isOriginAllowed(origin));
app.use(cors({ origin: corsOrigin, ...CORS_OPTIONS }));
// Body limits: auth/PIN payloads are tiny — cap them hard; the general
// parser keeps room for base64 uploads incl. 5MB logo-overlay video.
const captureRawBody = (req, _res, buf) => { req.rawBody = buf; };
app.use(['/api/auth', '/api/profile/pin', '/api/guest/claim'], express.json({ limit: '16kb', verify: captureRawBody }));
app.use(express.json({ limit: '9mb', verify: captureRawBody }));
/* v11.4.0 API protection: generous general limit, stricter admin,
 * strict IP+account limit on credential endpoints. 429 = JSON +
 * Retry-After. Counters are in-memory (single Lightsail container). */
const accountOf = (req) => String(req.body?.email || req.dbUser?.email || '').trim().toLowerCase() || null;
const generalRateLimit = security.createRateLimiter({ name: 'general', windowMs: 60 * 1000, max: 600 });
const adminRateLimit = security.createRateLimiter({ name: 'admin', windowMs: 60 * 1000, max: 240 });
const authRateLimit = security.createRateLimiter({ name: 'auth', windowMs: 15 * 60 * 1000, max: 10, accountKey: accountOf, ipMax: 40, skipSuccessful: true });
const pinRateLimit = security.createRateLimiter({ name: 'pin', windowMs: 15 * 60 * 1000, max: 10, accountKey: accountOf, ipMax: 40, skipSuccessful: true });
app.use('/api', (req, res, next) => {
  if (req.path === '/ping' || req.path === '/health') return next();
  if (req.path.startsWith('/admin')) return adminRateLimit(req, res, next);
  return generalRateLimit(req, res, next);
});

/* v10.2 graceful degradation: when Neon is quota-suspended/unreachable the
 * server still answers ping/health and every other API route gets a friendly
 * 503 instead of a crash-loop / blank failure. Recovery is automatic
 * (background probe below) — no restart needed when the DB returns. */
const dbDegraded = () => {
  try { return store.dbState().degraded; } catch { return false; }
};
app.use('/api', (req, res, next) => {
  if (req.method === 'OPTIONS') return next();
  if (req.path === '/ping' || req.path === '/health') return next();
  if (!dbDegraded()) return next();
  const state = store.dbState();
  return res.status(503).json({
    error: state.state === 'quota'
      ? 'Database limit reached — Telnexa is in maintenance mode until the database quota resets or is upgraded. Your data is safe.'
      : 'Database is temporarily unreachable — please retry in a moment.',
    code: state.state === 'quota' ? 'db_quota' : 'db_unavailable',
    degraded: true, db: state.state,
  });
});

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: corsOrigin, methods: CORS_OPTIONS.methods } });

/* ---------- helpers ---------- */
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  if (!e.status || e.status === 500 || e.status === 502) console.error(e);
  res.status(e.status || 500).json({
    error: e.friendly || e.message || 'Server error',
    ...(e.code ? { code: e.code } : {}),
    ...(e.duplicate ? { duplicate: true, show: e.show || null } : {}),
  });
});
const fail = (status, message, code) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
const parseTheme = (t) => {
  if (!t) return null;
  if (typeof t === 'object') return t;
  try { return JSON.parse(t); } catch { return null; }
};
const safeStaffMeta = (u) => {
  const meta = (u?.staffMeta && typeof u.staffMeta === 'object') ? { ...u.staffMeta } : null;
  if (!meta) return null;
  delete meta.face; // descriptor vector: server-only, never sent to clients
  delete meta.clockBypass;
  if (meta.premium) {
    meta.premium = { plan: meta.premium.plan, until: meta.premium.until, source: meta.premium.source };
  }
  if (meta.employeeProfile) {
    meta.employeeProfile = v9.publicEmployeeProfile(meta.employeeProfile);
  }
  return meta;
};
const publicUser = (u) => ({
  id: u.id, email: u.email, name: u.name, role: u.role, theme: parseTheme(u.theme),
  avatar_url: mediaRefs.userAvatar(u), avatarUrl: mediaRefs.userAvatar(u),
  email_verified: !!u.emailVerified, emailVerified: !!u.emailVerified,
  // v6: captions preference (player enforces it client-side), push
  // notification preferences, and ban state (admin views).
  captionsEnabled: !!u.captionsEnabled, captions_enabled: !!u.captionsEnabled,
  notificationPrefs: normalizeNotificationPrefs(u.notificationPrefs),
  notification_prefs: normalizeNotificationPrefs(u.notificationPrefs),
  banned: !!u.banned,
  // v6.1 staff: role is super_admin | employee | user ('admin' legacy =
  // super_admin). permissions = effective keys the UI may show.
  staffPreset: u.staffPreset || null, staff_preset: u.staffPreset || null,
  staffSuspended: !!u.staffSuspended, staff_suspended: !!u.staffSuspended,
  staffPermissions: normalizePermissions(u.staffPermissions),
  permissions: effectivePermissions(u),
  isSuperAdmin: isSuperAdmin(u), isEmployee: isEmployee(u), isStaff: isStaff(u),
  isManager: isManager(u), staffRoleLabel: staffRoleLabel(u),
  lastActiveAt: u.lastActiveAt || null, last_active_at: u.lastActiveAt || null,
  staffMeta: safeStaffMeta(u),
  // v9 premium summary (badge / gates); full billing via /api/premium/me.
  premium: v9.premiumStatus(u),
  isPremium: v9.isPremium(u),
  adFree: v9.adFreeStatus(u), isAdFree: v9.isAdFree(u), adFreeUntil: v9.adFreeStatus(u).until,
  // v10 uploader (Studio) status; grandfathering resolved by
  // ensureUploader on login/me and live in requireUploader.
  uploaderStatus: v10.uploaderStatus(u),
  isUploader: v10.uploaderStatus(u) === 'approved',
  // v10.1 subtitle language default (off | en | hi | gu).
  subtitleLang: ['off', 'en', 'hi', 'gu'].includes(u.staffMeta?.subtitleLang)
    ? u.staffMeta.subtitleLang : 'off',
  created_at: u.createdAt || null, createdAt: u.createdAt || null,
  hasAccessPin: !!u.accessPinHash, // v11.3 PIN gate (hash never sent)
  twoFactorEnabled: !!u.totpEnabled, googleLinked: !!u.googleSub,
});

/* ---------- admin + employees (v6 / v6.1) ---------- */
// ADMIN_EMAILS=you@example.com,other@example.com — those accounts are
// super admins (full access, manage employees), auto-promoted on
// register, login, any authenticated request, and at boot. Legacy
// role 'admin' rows are migrated to 'super_admin' on boot. Employees
// (role 'employee') only get the features their permission toggles
// allow — enforced here per endpoint, mirrored in the admin UI.
const adminEmails = () => String(process.env.ADMIN_EMAILS || '')
  .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
const isAdminEmail = (email) => adminEmails().includes(String(email || '').trim().toLowerCase());
async function ensureAdminRole(user) {
  if (!user) return user;
  if (isAdminEmail(user.email) && user.role !== 'super_admin') {
    return (await store.updateUser(user.id, { role: 'super_admin' }))
      || { ...user, role: 'super_admin' };
  }
  if (user.role === 'admin') { // legacy row, pre-v6.1
    return (await store.updateUser(user.id, { role: 'super_admin' }))
      || { ...user, role: 'super_admin' };
  }
  return user;
}
async function promoteAdminEmails() {
  for (const email of adminEmails()) {
    const user = await store.findUserByEmail(email).catch(() => null);
    if (user) await ensureAdminRole(user).catch(() => {});
  }
  // Migrate any remaining legacy admins even without ADMIN_EMAILS.
  const users = await store.listAllUsers('', 10000).catch(() => []);
  for (const u of users) if (u.role === 'admin') await ensureAdminRole(u).catch(() => {});
}
const staffUser = (req) => (isAdminEmail(req.dbUser?.email)
  ? { ...req.dbUser, role: 'super_admin' } : req.dbUser);
function requireSuperAdmin(req, _res, next) {
  if (isSuperAdmin(staffUser(req))) return next();
  return next(fail(403, 'Super admin access required', 'super_admin_required'));
}
const requirePermission = (key) => (req, _res, next) => {
  if (hasPermission(staffUser(req), key)) return next();
  return next(fail(403, `You do not have permission: ${key}`, 'permission_denied'));
};
function requireAdmin(req, _res, next) { // any staff member
  if (isStaff(staffUser(req))) return next();
  return next(fail(403, 'Admin access required'));
}
/* ---------- v10: uploader gate + wake-up stats ---------- */
const wakeStats = {
  bootAt: new Date().toISOString(), pingCount: 0, lastPingAt: null,
  // A boot after the first in a process lifetime cannot be counted
  // here; coldStarts counts boots seen via a persisted marker below.
  coldStarts: 0,
};
/* v10.2: one in-memory scheduler for ALL background work. Timers only
 * check due-times in memory; the DB is touched only when a job is due,
 * jobs are batched into fewer windows, and nothing runs while degraded. */
const jobScheduler = dbSaver.createScheduler({ isDegraded: () => dbDegraded(), tickMs: 15000 });
let lastIdleJobWindowAt = 0;
async function noteWakePing() {
  wakeStats.pingCount += 1;
  wakeStats.lastPingAt = new Date().toISOString();
  adminV8.notePing();
}
/** Grandfather existing owners/editors + staff into uploader status. */
async function ensureUploader(user) {
  if (!user) return user;
  const channels = await store.listChannelsForUser(user.id).catch(() => []);
  const status = v10.uploaderStatus(user, channels);
  if (status === 'approved' && user.staffMeta?.uploader?.status !== 'approved'
    && !['super_admin', 'admin', 'employee'].includes(user.role)) {
    const meta = { ...(user.staffMeta || {}),
      uploader: { status: 'approved', since: new Date().toISOString(), source: 'grandfathered' } };
    return (await store.updateUser(user.id, { staffMeta: meta }).catch(() => null)) || user;
  }
  return user;
}
async function requireUploader(req) {
  const user = await ensureUploader(req.dbUser);
  req.dbUser = user;
  const channels = await store.listChannelsForUser(req.user.id).catch(() => []);
  if (!v10.isUploader(user, channels)) {
    const status = v10.uploaderStatus(user, channels);
    throw fail(403, status === 'pending'
      ? 'Your uploader request is waiting for admin approval.'
      : 'Studio is for uploaders. Tap "Become an uploader" on Home or Profile to unlock channel creation.',
    'uploader_required');
  }
  return user;
}
async function logAdmin(req, action, targetType, targetId, details = null) {
  try {
    await store.createAdminAudit({
      adminId: req.user?.id || null, action, targetType, targetId, details,
    });
  } catch (e) { console.error('[admin-audit]', e.message); }
}
// `ver` = users.token_version at sign time. Bumping token_version
// (logout-all / password change / reset) invalidates every older token.
const sign = (u) => jwt.sign(
  { sub: u.id, email: u.email, role: u.role, ver: Number(u.tokenVersion) || 0 },
  JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '7d' },
);

async function auth(req, _res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return next(fail(401, 'Login required'));
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.type) return next(fail(401, 'This token cannot be used as a login session'));
    let user = await store.findUserById(payload.sub);
    if (!user) return next(fail(401, 'Invalid or expired token'));
    if ((Number(payload.ver) || 0) !== (Number(user.tokenVersion) || 0)) {
      return next(fail(401, 'Session has been signed out — please log in again'));
    }
    if (user.banned) return next(fail(403, 'This account has been suspended', 'account_banned'));
    user = await ensureAdminRole(user);
    if (isStaff(user)) {
      const last = user.lastActiveAt ? new Date(user.lastActiveAt).getTime() : 0;
      if (Date.now() - last > (dbSaver.saverEnabled() ? 30 : 5) * 60 * 1000) {
        user = (await store.updateUser(user.id, { lastActiveAt: new Date() }).catch(() => null)) || user;
      }
    }
    req.user = payload; req.user.id = payload.sub; req.dbUser = user; next();
  } catch (e) { next(e.code?.startsWith('db_') ? e : (e.status ? e : fail(401, 'Invalid or expired token'))); }
}
function guestAuth(req, _res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return next(fail(401, 'Guest code required'));
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.type !== 'guest') return next(fail(401, 'Guest token required'));
    req.guest = payload; next();
  } catch { next(fail(401, 'Invalid or expired guest token')); }
}
async function optionalAuth(req, _res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (token) {
    try {
      const payload = jwt.verify(token, JWT_SECRET);
      if (payload.type !== 'guest') {
        const user = await store.findUserById(payload.sub);
        if (user && !user.banned
          && (Number(payload.ver) || 0) === (Number(user.tokenVersion) || 0)) {
          req.user = payload; req.user.id = payload.sub; req.dbUser = user;
        }
      }
    } catch { /* ignore */ }
  }
  next();
}

/* rate limiting: see security.js (general/admin/auth/pin limiters
 * wired near the top). YouTube @handle lookups hit YouTube; keep them
 * polite (30 per 15 min per IP+account). */
const ytResolveRateLimit = security.createRateLimiter({
  name: 'yt-resolve', windowMs: 15 * 60 * 1000, max: 30, accountKey: accountOf,
});
const analyticsRateLimit = security.createRateLimiter({ name: 'analytics', windowMs: 60 * 1000, max: 300 });

/* ---------- email (verification / password reset) ---------- */
// Brevo HTTPS API first (Render free blocks outbound SMTP ports), SMTP
// fallback for local/paid hosts. See server/src/email.js.
const appUrl = () => String(
  process.env.APP_URL || String(process.env.CLIENT_ORIGIN || '').split(',')[0] || 'http://localhost:5173',
).replace(/\/+$/, '');
const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('hex');

/**
 * Returns true if a provider accepted the email. With no provider,
 * log the link server-side in non-production/demo mode only (never
 * returned via API), so local/demo flows still work.
 */
async function sendLinkEmail(to, subject, link, intro) {
  if (emailConfigured()) {
    return sendProviderLinkEmail({ to, subject, link, intro });
  }
  if (process.env.NODE_ENV !== 'production' || store.mode === 'memory') {
    console.log(`[email] no provider configured; ${subject} for ${to}: ${link}`);
  } else {
    console.warn('[email] no email provider configured (set BREVO_API_KEY + EMAIL_FROM) — cannot send:', subject, 'to', to);
  }
  return false;
}

/* ---------- v11.4.1 R2 free-tier guard ---------- */
// Notify super admins BEFORE the R2 free tier ends (70/85/95% default):
// in-app alert row + socket notice, email (Brevo/SMTP if configured),
// push (if configured). Once per threshold per month (r2Usage dedupe).
async function notifyR2Alert(alert) {
  const users = await store.listAllUsers('', 10000).catch(() => []);
  const supers = users.filter((u) => isSuperAdmin(u) || isAdminEmail(u.email));
  await store.v8Create('alerts', {
    type: 'r2_usage', severity: alert.threshold >= 95 ? 'critical' : 'warning',
    title: alert.title, body: alert.body, metric: alert.metric,
    threshold: alert.threshold, pct: alert.pct,
    acknowledgedAt: null, acknowledgedBy: null,
  }).catch((e) => console.error('[r2-usage] alert row failed:', e.message));
  for (const u of supers) {
    io.to(`user:${u.id}`).emit('notification:staff',
      { title: alert.title, body: alert.body, url: '/admin' });
  }
  if (supers.length) {
    await sendPushToUsers(supers.map((u) => u.id),
      { title: alert.title, body: alert.body, url: '/admin' }, null);
  }
  if (emailConfigured()) {
    const emails = [...new Set([...adminEmails(), ...supers.map((u) => u.email)])];
    for (const to of emails) {
      // eslint-disable-next-line no-await-in-loop
      await sendPlainEmail({ to, subject: `Telnexa: ${alert.title}`,
        text: `${alert.body}\n\nAdmin: ${appUrl()}/admin (System health → R2 free-tier guard)` })
        .catch(() => false);
    }
  }
  console.warn(`[r2-usage] ${alert.title} — ${alert.body}`);
}
const r2Usage = createR2UsageTracker({
  store, notify: notifyR2Alert,
  bucketName: () => mediaStorage.adminStatus().bucket || '',
});
mediaStorage.setGuardCheck(() => r2Usage.guardReason());
mediaStorage.setUsageHook((u) => r2Usage.recordUpload(u));
const r2UsageSummary = () => r2Usage.summary({
  configured: mediaStorage.configured(),
  provider: mediaStorage.status().provider,
});

async function issueVerification(user) {
  const token = newToken();
  const updated = await store.updateUser(user.id, {
    verificationTokenHash: hashToken(token),
    verificationExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  });
  const emailSent = await sendLinkEmail(
    user.email, 'Verify your Telnexa email',
    `${appUrl()}/verify-email?token=${token}`,
    'Welcome to Telnexa — confirm this email address to unlock sharing, public channels and guest access. The link expires in 24 hours.',
  );
  return { user: updated || user, emailSent };
}

/* ---------- v8 advanced admin (roles/tasks/chat/approvals/flags...) ---------- */
let adminV9 = null; // created below; clock gate closure reads it lazily
const adminV8 = createAdminV8({
  app, store, io, auth, wrap, fail, logAdmin, publicUser, staffUser,
  sendPushToUsers, sendLinkEmail, appUrl, emailConfigured, emailProvider,
  pushConfigured: () => pushSender.configured(), JWT_SECRET, adminEmails,
  decorateChannel: (...args) => decorateChannel(...args),
  // v9: employees must clock in (face scan) before staff-area access.
  clockGate: (req, me) => (adminV9 ? adminV9.checkClockGate(req, me) : null),
  version: VERSION, perfCache, perfTtls,
});
/* ---------- v9 premium/HR/face-clock (see adminV9.js) ---------- */
adminV9 = createAdminV9({
  app, store, io, auth, optionalAuth, wrap, fail, logAdmin, publicUser,
  staffUser, adminV8, appUrl, perfCache, perfTtls,
});
/* v10.10 advanced remote access (devices/grants/locks/scenes/security) */
const remoteAccess = createRemoteAccess({
  store, io, fail, adminV8, sendPushToUsers, bcrypt, code,
});
/* v10.11 AI Employees (Admin → AI TEAM) */
const aiTeam = createAiTeam({
  app, store, io, auth, wrap, fail, adminV8, requirePermission,
  logAdmin, sendPushToUsers, staffUser, isSuperAdmin,
  version: VERSION, searchYoutube,
});

function requireVerified(req) {
  if (!req.dbUser?.emailVerified) {
    throw fail(403, 'Please verify your email first — check your inbox for the verification link', 'email_unverified');
  }
}

function validatePasswordStrength(password) {
  const problem = security.passwordProblem(password);
  if (problem) throw fail(400, problem, 'weak_password');
  return String(password);
}

/** Logo/avatar: http(s) URL (sane length) or data URL up to 500KB decoded. */
const MAX_IMAGE_BYTES = 500 * 1024;
function maxImageBytes() {
  try {
    const kb = adminV8.settings().limits.uploadSizeKb;
    if (kb) return kb * 1024;
  } catch { /* admin module not ready yet */ }
  // v10.2 saver: client compresses to <300KB; cap stored images there too.
  return dbSaver.saverEnabled() ? 300 * 1024 : MAX_IMAGE_BYTES;
}
const KEEP_EXISTING_MEDIA = '__keep_existing_media__';
/** Magic-byte sniff so a renamed non-image cannot pass as an image. */
function imageMagicOk(type, buf) {
  if (!buf || buf.length < 4) return false;
  switch (type) {
    case 'image/png': return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    case 'image/jpeg': return buf[0] === 0xff && buf[1] === 0xd8;
    case 'image/gif': return buf.toString('ascii', 0, 4) === 'GIF8';
    case 'image/webp': return buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
    case 'image/avif': return buf.toString('ascii', 4, 8) === 'ftyp';
    case 'image/svg+xml': return buf.toString('utf8', 0, 512).trimStart().startsWith('<')
      && !v1146.svgProblem(buf); // attack 14: script SVG rejected
    default: return false;
  }
}
function validateImageField(value, label = 'Image') {
  const v = String(value ?? '').trim();
  if (!v) return '';
  // v10.2: edit forms send back our cached /api/media/... reference —
  // that means "unchanged", never overwrite the stored original with it.
  if (v.includes('/api/media/')) return KEEP_EXISTING_MEDIA;
  const dataUrl = /^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(v);
  if (dataUrl) {
    if (!mediaStorage.isImageType(dataUrl[1])) {
      throw fail(400, `${label} must be a PNG, JPG, WebP, GIF, SVG or AVIF image`);
    }
    const buf = Buffer.from(dataUrl[2].replace(/\s/g, ''), 'base64');
    if (!imageMagicOk(dataUrl[1].toLowerCase(), buf)) {
      throw fail(400, `${label} file content does not match its image type`);
    }
    const bytes = buf.length;
    const max = maxImageBytes();
    if (bytes > max) {
      throw fail(413, `${label} image is too large (${Math.round(bytes / 1024)}KB) — max ${Math.round(max / 1024)}KB (admin upload limit)`);
    }
    return v;
  }
  if (/^https?:\/\//i.test(v)) {
    if (v.length > 2048) throw fail(400, `${label} URL is too long (max 2048 characters)`);
    const problem = security.publicUrlProblem(v); // SSRF: no private/metadata hosts
    if (problem) throw fail(400, `${label} URL blocked: ${problem}`, 'ssrf_blocked');
    return v;
  }
  throw fail(400, `${label} must be an http(s) URL or an uploaded image`);
}

const ROLE_RANK = { viewer: 1, remote: 2, editor: 3, owner: 4 };
async function requireChannelRole(userId, channelId, minRole) {
  const member = await store.getMember(channelId, userId);
  // v11.2 Manager/super admin: editor access to EVERY channel
  // (incl. owner channels 101/104-110) for logos/shows/sync.
  // Owner-only actions (delete channel, member roles) stay owner/super.
  if (!member || ROLE_RANK[member.role] < ROLE_RANK[minRole]) {
    const user = await store.findUserById(userId).catch(() => null);
    if (user && isManager(user) && minRole !== 'owner') {
      return { channelId, userId, role: 'editor', source: 'manager' };
    }
    if (user && isSuperAdmin(user)) return { channelId, userId, role: 'owner', source: 'super_admin' };
  }
  if (!member) throw fail(403, 'You do not have access to this channel');
  if (ROLE_RANK[member.role] < ROLE_RANK[minRole]) {
    // Store subscribers / shared viewers are view-only: watching and
    // remote-selecting is allowed, editing anything is not.
    throw fail(403, member.role === 'viewer'
      ? 'This channel is view-only for you — only its owner/editors can change it'
      : 'You do not have permission to do that on this channel');
  }
  return member;
}

/**
 * Channel payload with the caller's access spelled out for the client:
 * role/myRole/accessRole, viewOnly (not owner/editor), subscribed
 * (added from the store), isOwner, plus logo_url alias of logoUrl.
 * `member` may be a membership row, a role string, or null (store list).
 */
function decorateChannel(channel, member, userId) {
  if (!channel) return channel;
  const role = typeof member === 'string' ? member : member?.role || channel.myRole || null;
  const source = (typeof member === 'object' && member?.source) || channel.source || channel.memberSource || null;
  const isOwner = channel.ownerId === userId || role === 'owner';
  return {
    ...channel,
    featured: !!channel.featured,
    premiumOnly: !!channel.premiumOnly, premium_only: !!channel.premiumOnly,
    category: channel.category || '',
    programmingSettings: programmingSettingsOf(channel),
    programming_settings: programmingSettingsOf(channel),
    autoProgramming: programmingSettingsOf(channel).enabled,
    hiddenFromStore: !!channel.hiddenFromStore,
    hidden_from_store: !!channel.hiddenFromStore,
    logoUrl: mediaRefs.channelLogo(channel), logo_url: mediaRefs.channelLogo(channel),
    logoOverlay: (() => { const o = v81.logoOverlayOf(channel);
      return { ...o, mediaUrl: mediaRefs.channelOverlay(channel, o.mediaUrl) }; })(),
    logo_overlay: (() => { const o = v81.logoOverlayOf(channel);
      return { ...o, mediaUrl: mediaRefs.channelOverlay(channel, o.mediaUrl) }; })(),
    logoOverlayResolved: (() => { const r = v81.resolveLogoOverlay(
      channel, adminV8.settings().features.logoOverlay);
      return { ...r, mediaUrl: mediaRefs.channelOverlay(channel, r.mediaUrl) }; })(),
    role, myRole: role, accessRole: role,
    source, memberSource: source,
    isOwner, isMine: isOwner,
    viewOnly: !(role === 'owner' || role === 'editor'),
    subscribed: source === 'store',
  };
}

/** Owner edits reach subscribers: channel room + every member's user room. */
async function emitChannelUpdated(channel, extra = {}) {
  // Broadcast payload is access-neutral (each client reloads its own
  // decorated copy via the API); it still carries logoUrl/logo_url.
  const payload = {
    channel: channel ? { ...channel, logoUrl: mediaRefs.channelLogo(channel), logo_url: mediaRefs.channelLogo(channel), logoOverlay: undefined } : null,
    ...extra,
  };
  const channelId = channel?.id || extra.deletedId || extra.channelId;
  if (channelId) io.to(`channel:${channelId}`).emit('channel:updated', payload);
  if (channelId) {
    try {
      const members = await store.listMembers(channelId);
      for (const m of members) io.to(`user:${m.userId}`).emit('channel:updated', payload);
    } catch { /* channel may already be deleted */ }
  }
  return payload;
}
async function emitShowUpdated(channelId, rawPayload) {
  const payload = {
    ...rawPayload,
    ...(rawPayload.show !== undefined ? { show: publicShow(rawPayload.show) } : {}),
    ...(Array.isArray(rawPayload.shows) ? { shows: publicShows(rawPayload.shows) } : {}),
    ...(Array.isArray(rawPayload.added) ? { added: publicShows(rawPayload.added) } : {}),
  };
  io.to(`channel:${channelId}`).emit('show:updated', payload);
  try {
    const members = await store.listMembers(channelId);
    for (const m of members) io.to(`user:${m.userId}`).emit('show:updated', payload);
  } catch { /* ignore */ }
  const channel = await store.getChannel(channelId).catch(() => null);
  if (channel) await emitChannelUpdated(channel);
}

/* ----- channel field validation (number / logo / public) ----- */
function validateChannelFields(body = {}) {
  const patch = {};
  if (body.name !== undefined && body.name !== null) patch.name = v1146.cleanText(body.name, 120);
  if (body.description !== undefined && body.description !== null) patch.description = v1146.cleanText(body.description, 1000);
  if (body.channelNumber !== undefined && body.channelNumber !== null && body.channelNumber !== '') {
    const n = Number(body.channelNumber);
    if (!Number.isInteger(n) || n < 1 || n > 9999) throw fail(400, 'Channel number must be a whole number between 1 and 9999');
    patch.channelNumber = n;
  }
  // Logo: accept logoUrl or logo_url. null/undefined means "no change"
  // (a blank form field must never wipe a saved logo); '' clears it.
  const logo = body.logoUrl !== undefined ? body.logoUrl : body.logo_url;
  if (logo !== undefined && logo !== null) patch.logoUrl = validateImageField(logo, 'Logo');
  if (body.isPublic !== undefined) patch.isPublic = !!body.isPublic;
  else if (body.is_public !== undefined) patch.isPublic = !!body.is_public;
  if (body.premiumOnly !== undefined) patch.premiumOnly = !!body.premiumOnly;
  else if (body.premium_only !== undefined) patch.premiumOnly = !!body.premium_only;
  if (body.category !== undefined && body.category !== null) {
    patch.category = normalizeCategory(body.category);
  }
  const programming = body.programmingSettings !== undefined
    ? body.programmingSettings : body.programming_settings;
  if (programming !== undefined && programming !== null) {
    patch.programmingSettings = programming; // normalised by caller (merges current)
  }
  const overlay = body.logoOverlay !== undefined ? body.logoOverlay : body.logo_overlay;
  if (overlay !== undefined && overlay !== null) {
    patch.logoOverlay = overlay; // normalised by caller (merges current)
  }
  return patch;
}

/** Normalise + global-mode-check a logo overlay patch. */
function applyLogoOverlayPatch(patch, existing) {
  if (patch.logoOverlay === undefined) return patch;
  try {
    patch.logoOverlay = v81.normalizeLogoOverlay(
      patch.logoOverlay, existing ? v81.logoOverlayOf(existing) : v81.defaultLogoOverlay());
  } catch (e) { throw fail(e.status || 400, e.message); }
  if (patch.logoOverlay.enabled
    && adminV8.settings().features.logoOverlay === 'force-off') {
    throw fail(403, 'Channel logo overlay is turned off for everyone by the admin', 'feature_disabled');
  }
  return patch;
}
function assertLimit(kind, currentCount, req) {
  const limits = adminV8.settings().limits;
  let limit = kind === 'channels' ? limits.maxChannelsPerUser
    : kind === 'shows' ? limits.maxShowsPerChannel : limits.maxAutoSyncFollows;
  // v9: premium users get higher limits (multiplier from Global Settings).
  if (limit > 0 && req?.dbUser && v9.isPremium(req.dbUser)) {
    limit *= Math.max(1, adminV8.settings().premium?.limitMultiplier || 5);
  }
  const err = v81.limitError(kind, currentCount, limit);
  if (err) {
    throw fail(403, req?.dbUser && !v9.isPremium(req.dbUser)
      ? `${err}. Premium raises this limit — see Profile → Premium.`
      : err, 'limit_reached');
  }
}
/** Premium-only channels: only premium owners may set the flag. */
function assertPremiumOnlyAllowed(req, fields) {
  if (!fields.premiumOnly) return;
  if (adminV8.settings().premium?.premiumOnlyChannels === false) {
    throw fail(403, 'Premium-only channels are turned off by the admin', 'feature_disabled');
  }
  if (!v9.isPremium(req.dbUser) && !isStaff(staffUser(req))) {
    throw fail(403, 'Premium-only channels need Premium — see Profile → Premium to upgrade or redeem a promo code.', 'premium_required');
  }
}
function premiumPreviewOf(channel) {
  const ai = normalizeProgramming(channel?.programmingSettings).ai || {};
  const p = ai.premium || {};
  return { count: Math.max(0, Math.min(20, Number(p.freePreviewShows) || 0)),
    showIds: Array.isArray(p.freePreviewShowIds) ? p.freePreviewShowIds : [],
    priceLabel: p.priceLabel || null, planDays: p.planDays || null };
}
function canSeeAllPremium(req, channel) {
  return !channel?.premiumOnly || channel.ownerId === req.user.id
    || isStaff(staffUser(req)) || v9.isPremium(req.dbUser);
}
function visibleShows(req, channel, shows) {
  if (canSeeAllPremium(req, channel)) return shows;
  const pv = premiumPreviewOf(channel);
  if (pv.showIds.length) return shows.filter((sh) => pv.showIds.includes(sh.id));
  return shows.slice(0, pv.count);
}
function assertCanAccessPremiumChannel(req, channel) {
  if (canSeeAllPremium(req, channel)) return;
  const pv = premiumPreviewOf(channel);
  if (pv.count > 0 || pv.showIds.length) return; // free preview: join allowed, rest locked
  throw fail(403, `"${channel.name}" is a Premium-only channel. Upgrade in Profile → Premium or redeem a promo code.`, 'premium_required');
}

/** Channel numbers are unique per owner (display fallback numbers included). */
async function assertChannelNumberFree(ownerId, channelNumber, excludeChannelId) {
  if (channelNumber == null) return;
  const channels = await store.listChannelsForUser(ownerId);
  const clash = channels.find((c) => c.ownerId === ownerId && c.id !== excludeChannelId && c.channelNumber === channelNumber);
  if (clash) throw fail(409, `Channel number ${channelNumber} is already used by "${clash.name}"`);
}

function validateScheduleTime(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (parseScheduleTime(value) === null) throw fail(400, 'Schedule time must be HH:MM (24-hour), e.g. 19:30');
  return String(value).trim();
}
function validateDurationSec(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 86400) throw fail(400, 'Duration must be a whole number of seconds');
  return n;
}

/* ---------- shows: custom sources, posters, media type ---------- */
/**
 * Show payload for clients: camelCase store fields plus snake_case
 * aliases (same style as channels/users). source_type is one of
 * youtube|mp4|webm|hls|embed; custom sources carry source_url and an
 * empty youtube_video_id, YouTube shows the reverse. Schedule/EPG/
 * auto-next only use duration_sec/schedule_time, so they work the
 * same for every source type.
 */
function publicShow(show) {
  if (!show) return show;
  const youtubeVideoId = show.youtubeVideoId || '';
  const youtubeUrl = show.youtubeUrl || '';
  const sourceType = show.sourceType || 'youtube';
  const sourceUrl = mediaRefs.showSource(show);
  const posterUrl = mediaRefs.showPoster(show);
  const mediaType = show.mediaType || 'show';
  const seasonNumber = show.seasonNumber ?? null;
  const episodeNumber = show.episodeNumber ?? null;
  return {
    ...show,
    youtubeVideoId, youtube_video_id: youtubeVideoId,
    youtubeUrl, youtube_url: youtubeUrl,
    sourceType, source_type: sourceType,
    sourceUrl, source_url: sourceUrl,
    posterUrl, poster_url: posterUrl,
    mediaType, media_type: mediaType,
    autoFollowId: show.autoFollowId || null, auto_follow_id: show.autoFollowId || null,
    autoAddedAt: show.autoAddedAt || null, auto_added_at: show.autoAddedAt || null,
    seasonNumber, season_number: seasonNumber,
    episodeNumber, episode_number: episodeNumber,
    category: show.category || '',
    description: show.description || '',
    subtitleUrl: show.subtitleUrl || '', subtitle_url: show.subtitleUrl || '',
    subtitleLang: show.subtitleLang || '', subtitle_lang: show.subtitleLang || '',
    channel_id: show.channelId,
    duration_sec: show.durationSec ?? null,
    schedule_time: show.scheduleTime ?? null,
    start_time: show.startTime ?? null,
    sort_order: show.sortOrder ?? 0,
    created_at: show.createdAt || null,
  };
}
const publicShows = (shows) => (shows || []).map(publicShow);

/** First defined value among alias keys, else undefined. */
const pickField = (body, keys) => {
  for (const k of keys) if (body?.[k] !== undefined) return body[k];
  return undefined;
};

function validateNumberField(value, label, max) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > max) {
    throw fail(400, `${label} must be a whole number between 0 and ${max}`);
  }
  return n;
}

/** Non-source show fields present in body (snake_case + camelCase). */
function commonShowFields(body = {}) {
  const fields = {};
  if (body.title !== undefined && body.title !== null) {
    fields.title = v1146.cleanText(body.title, 300);
  }
  const poster = pickField(body, ['poster_url', 'posterUrl', 'poster', 'thumbnail']);
  if (poster !== undefined) {
    const v = poster === null ? '' : validateImageField(poster, 'Poster');
    // v10.2 media reference sent back by an edit form = unchanged.
    if (v !== KEEP_EXISTING_MEDIA) fields.posterUrl = v;
  }
  const mediaType = pickField(body, ['media_type', 'mediaType']);
  if (mediaType !== undefined) {
    const normalized = normalizeMediaType(mediaType);
    if (normalized === undefined) throw fail(400, 'media_type must be show, movie or episode');
    fields.mediaType = normalized || 'show';
  }
  const season = validateNumberField(
    pickField(body, ['season_number', 'seasonNumber', 'season']), 'Season number', 999);
  if (season !== undefined) fields.seasonNumber = season;
  const episode = validateNumberField(
    pickField(body, ['episode_number', 'episodeNumber', 'episode']), 'Episode number', 9999);
  if (episode !== undefined) fields.episodeNumber = episode;
  const scheduleTime = pickField(body, ['scheduleTime', 'schedule_time']);
  if (scheduleTime !== undefined) fields.scheduleTime = validateScheduleTime(scheduleTime);
  const duration = pickField(body, ['durationSec', 'duration_sec', 'duration']);
  if (duration !== undefined) fields.durationSec = validateDurationSec(duration);
  const startTime = pickField(body, ['startTime', 'start_time']);
  if (startTime !== undefined) fields.startTime = startTime || null;
  if (body.category !== undefined && body.category !== null) {
    fields.category = normalizeCategory(body.category);
  }
  if (body.description !== undefined && body.description !== null) {
    fields.description = String(body.description).trim().slice(0, 1000);
  }
  const subtitleUrl = pickField(body, ['subtitleUrl', 'subtitle_url']);
  if (subtitleUrl !== undefined) {
    const v = String(subtitleUrl || '').trim();
    if (v.length > 1500000 || (v && !/^(https?:\/\/|data:text\/(vtt|plain|x-subrip)[;,])/i.test(v))) {
      throw fail(400, 'subtitle_url must be an https .vtt/.srt link or an uploaded subtitle file');
    }
    fields.subtitleUrl = v;
  }
  const subtitleLang = pickField(body, ['subtitleLang', 'subtitle_lang']);
  if (subtitleLang !== undefined) {
    fields.subtitleLang = ['en', 'hi', 'gu'].includes(String(subtitleLang).toLowerCase())
      ? String(subtitleLang).toLowerCase() : '';
  }
  const sortOrder = pickField(body, ['sortOrder', 'sort_order']);
  if (sortOrder !== undefined) {
    fields.sortOrder = validateNumberField(sortOrder, 'Sort order', 100000) ?? 0;
  }
  return fields;
}

const SOURCE_FIELD_KEYS = [
  'source_type', 'sourceType', 'source_url', 'sourceUrl', 'url',
  'youtube_video_id', 'youtubeVideoId', 'videoId', 'youtube_url', 'youtubeUrl',
];
const resolveSourceOr400 = (input) => {
  try { return resolveShowSource(input); } catch (e) {
    throw fail(e.status || 400, e.message, e.code || 'unsupported_source');
  }
};

/**
 * Source fields for a create (existing=null) or a PATCH. PATCH rules:
 * no source field = unchanged; a new source_url/url is re-detected
 * (keeping the current type as a fallback for extension-less URLs,
 * e.g. editing an embed/mp4 URL); source_type alone re-types the
 * current URL (embed override allowed); YouTube fields switch back
 * to YouTube and clear source_url.
 */
function sourceShowFields(body = {}, existing = null) {
  const explicitType = pickField(body, ['source_type', 'sourceType']);
  if (explicitType !== undefined && normalizeSourceType(explicitType) === undefined) {
    throw fail(400, `source_type must be one of ${SOURCE_TYPES.join(', ')}`, 'invalid_source_type');
  }
  const sourceUrl = pickField(body, ['source_url', 'sourceUrl']);
  const youtubeVideoId = pickField(body, ['youtube_video_id', 'youtubeVideoId', 'videoId']);
  const youtubeUrl = pickField(body, ['youtube_url', 'youtubeUrl']);
  const hasSourceField = SOURCE_FIELD_KEYS.some((k) => body?.[k] !== undefined);
  if (existing && !hasSourceField) return {};
  // v10.2: our cached media reference sent back = source unchanged.
  if (existing && [sourceUrl, body.url].some(
    (v) => typeof v === 'string' && v.includes('/api/media/'))) return {};

  const input = {
    sourceType: explicitType, sourceUrl, url: body.url, youtubeVideoId, youtubeUrl,
  };
  if (!existing) return resolveSourceOr400(input);

  const hasUrl = [sourceUrl, body.url].some((v) => v !== undefined && v !== null && String(v).trim() !== '');
  const clearsUrl = [sourceUrl, body.url].some((v) => v !== undefined && (v === null || String(v).trim() === ''));
  const hasYoutube = [youtubeVideoId, youtubeUrl]
    .some((v) => v !== undefined && v !== null && String(v).trim() !== '');

  if (hasUrl || hasYoutube) {
    try {
      return resolveSourceOr400(input);
    } catch (e) {
      // Editing the URL of an existing custom show without restating
      // its type: keep that type (embed page / signed media URL).
      if (hasUrl && !hasYoutube && explicitType === undefined
        && existing.sourceType && existing.sourceType !== 'youtube') {
        return resolveSourceOr400({ ...input, sourceType: existing.sourceType });
      }
      throw e;
    }
  }
  if (clearsUrl) {
    if ((explicitType === undefined || normalizeSourceType(explicitType) === 'youtube')
      && existing.youtubeVideoId) {
      return {
        sourceType: 'youtube', sourceUrl: '',
        youtubeVideoId: existing.youtubeVideoId,
        youtubeUrl: existing.youtubeUrl || `https://www.youtube.com/watch?v=${existing.youtubeVideoId}`,
      };
    }
    throw fail(400, 'source_url cannot be empty — paste a video URL or switch source_type to youtube with a YouTube URL/id', 'invalid_source_url');
  }
  // source_type alone: re-type the current source.
  const type = normalizeSourceType(explicitType);
  if (!type || type === (existing.sourceType || 'youtube')) return {};
  if (type === 'youtube') {
    if (existing.youtubeVideoId) {
      return {
        sourceType: 'youtube', sourceUrl: '', youtubeVideoId: existing.youtubeVideoId,
        youtubeUrl: existing.youtubeUrl || `https://www.youtube.com/watch?v=${existing.youtubeVideoId}`,
      };
    }
    throw fail(400, 'Switching to source_type "youtube" needs a YouTube URL or video id', 'invalid_source_url');
  }
  if (existing.sourceUrl) return resolveSourceOr400({ sourceType: type, sourceUrl: existing.sourceUrl });
  if (type === 'embed' && existing.youtubeVideoId) {
    return resolveSourceOr400({ sourceType: 'embed', youtubeVideoId: existing.youtubeVideoId });
  }
  throw fail(400, `Switching to source_type "${type}" needs a source_url`, 'invalid_source_url');
}

/** Full create fields (defaults filled, title defaulted from source). */
function parseShowCreate(body = {}) {
  const fields = { ...sourceShowFields(body), ...commonShowFields(body) };
  if (!fields.title) {
    fields.title = fields.sourceType === 'youtube'
      ? `YouTube ${fields.youtubeVideoId}`
      : titleFromSourceUrl(fields.sourceUrl) || 'Custom video';
  }
  return {
    posterUrl: '', mediaType: 'show', seasonNumber: null, episodeNumber: null,
    category: '', description: '',
    scheduleTime: null, durationSec: null, startTime: null, ...fields,
  };
}

/** PATCH fields (only what was sent; title may not be blanked). */
function parseShowPatch(body = {}, existing) {
  const fields = { ...sourceShowFields(body, existing), ...commonShowFields(body) };
  if (fields.title !== undefined && !fields.title) throw fail(400, 'Title cannot be empty');
  return fields;
}

/** Duplicate = same YouTube id OR same source_url within the channel. */
function findDuplicateShow(existing, fields, excludeId = null) {
  return (existing || []).find((s) => s.id !== excludeId && (
    (fields.youtubeVideoId && s.youtubeVideoId === fields.youtubeVideoId)
    || (fields.sourceUrl && s.sourceUrl && s.sourceUrl === fields.sourceUrl)
  )) || null;
}
function throwDuplicateShow(duplicate) {
  throw Object.assign(
    fail(409, `"${duplicate.title}" is already in this channel`, 'duplicate_show'),
    { duplicate: true, show: publicShow(duplicate) },
  );
}

/* ---------- screensaver settings (per user) ---------- */
const SCREENSAVER_DEFAULTS = {
  enabled: true, delayMinutes: 5, clock24: true, showWeather: false,
  city: '', showPhotos: true, photoStyle: 'collage', showPairing: true,
};
function screensaverSettingsOf(user) {
  const saved = user?.screensaverSettings;
  const parsed = typeof saved === 'string' ? parseTheme(saved) : saved;
  return { ...SCREENSAVER_DEFAULTS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
}
function validateScreensaverPatch(body = {}, current) {
  const next = { ...current };
  const bool = (key, aliases = []) => {
    for (const k of [key, ...aliases]) {
      if (body[k] !== undefined) { next[key] = !!body[k]; return; }
    }
  };
  bool('enabled'); bool('clock24'); bool('showWeather'); bool('showPhotos'); bool('showPairing');
  const delay = body.delayMinutes !== undefined ? body.delayMinutes : body.delay_minutes;
  if (delay !== undefined) {
    const n = Number(delay);
    if (![0, 1, 3, 5, 10, 15].includes(n)) {
      throw fail(400, 'Screensaver delay must be 1, 3, 5, 10 or 15 minutes (0 = never)');
    }
    next.delayMinutes = n;
  }
  if (body.city !== undefined) next.city = String(body.city || '').trim().slice(0, 100);
  if (body.photoStyle !== undefined) {
    const style = String(body.photoStyle || '').trim();
    if (!/^[\w-]{1,30}$/.test(style)) throw fail(400, 'Invalid photo style');
    next.photoStyle = style;
  }
  return next;
}

/** Broadcast current playback + channel/shows to everyone watching a TV. */
async function emitPlayback(tvId) {
  const payload = await nowPlaying(tvId);
  io.to(`tv:${tvId}`).emit('playback:change', payload);
  return payload;
}
async function nowPlaying(tvId) {
  const [tv, storedPlayback] = await Promise.all([store.getTv(tvId), store.getPlayback(tvId)]);
  let playback = storedPlayback;
  let channel = null, shows = [], schedule = null, ownerTheme = null, live = null;
  const serverNow = new Date();
  let screensaver = { ...SCREENSAVER_DEFAULTS };
  if (playback?.channelId) {
    channel = await store.getChannel(playback.channelId);
    if (channel) channel = {
      ...channel, logoUrl: channel.logoUrl || '', logo_url: channel.logoUrl || '',
      logoOverlay: v81.logoOverlayOf(channel),
      logoOverlayResolved: v81.resolveLogoOverlay(channel, adminV8.settings().features.logoOverlay),
    };
    const rawShows = await store.listShows(playback.channelId);
    shows = publicShows(rawShows);
    // v8.0.2 single source of truth: guide ON NOW == TV == phone ==
    // remote. `live` is derived from the identical guide schedule
    // the EPG serves; clients join at live.programme.offsetSec using
    // serverNow for clock-skew correction, never from 0.
    const broadcast = liveBroadcast(channel, rawShows, serverNow);
    schedule = broadcast.schedule;
    // Explicit on-demand (selectShow / next / restart / catch-up sent
    // to TV) holds until the next programme boundary, then the TV
    // rejoins the live broadcast like every other screen.
    const overrideAt = playback.restartOverrideAt ? new Date(playback.restartOverrideAt) : null;
    const boundaryPassed = !!(overrideAt && schedule.now
      && new Date(schedule.now.startsAt) > overrideAt);
    const overrideActive = !!(playback.restartOverrideShowId && overrideAt && !boundaryPassed);
    if (overrideActive) {
      const show = shows.find((x) => x.id === playback.restartOverrideShowId);
      live = {
        mode: 'ondemand', serverNow: serverNow.toISOString(), timeZone: tz.TIME_ZONE,
        programme: show ? {
          programmeId: null, showId: show.id,
          startsAt: overrideAt.toISOString(), endsAt: null,
          offsetSec: playback.playing
            ? Math.max(0, Math.floor((serverNow - overrideAt) / 1000)) : 0,
          progress: show.durationSec
            ? Math.min(1, Math.max(0, (serverNow - overrideAt) / 1000 / show.durationSec)) : 0,
          source: 'ondemand',
        } : null,
        next: broadcast.next,
      };
      playback = { ...playback, showId: playback.restartOverrideShowId };
    } else {
      live = {
        mode: 'live', serverNow: serverNow.toISOString(), timeZone: tz.TIME_ZONE,
        programme: broadcast.programme, next: broadcast.next,
      };
      // Effective show is whatever the guide says is on NOW, even if
      // the stored row still names an earlier programme (TV reopened
      // hours later, paused through a boundary, rotation channel).
      if (broadcast.programme?.showId) {
        playback = { ...playback, showId: broadcast.programme.showId };
      }
    }
  }
  if (tv?.ownerId) {
    const owner = await store.findUserById(tv.ownerId);
    ownerTheme = parseTheme(owner?.theme);
    screensaver = screensaverSettingsOf(owner);
  }
  const lastActor = playback?.lastActorName
    ? { name: playback.lastActorName, action: playback.lastAction || '', at: playback.updatedAt || null }
    : null;
  return { tv, playback, channel, shows, schedule, live, serverNow: serverNow.toISOString(), timeZone: tz.TIME_ZONE, ownerTheme, lastActor, screensaver, screensaverSettings: screensaver };
}

/** Check a guest session row is still usable; throws with a clear message. */
function assertGuestUsable(session, tvId) {
  if (!session || (tvId && session.tvId !== tvId)) throw fail(403, 'Guest access is not valid for this TV');
  if (session.revoked) throw fail(403, 'Guest access has been revoked by the owner');
  if (new Date(session.expiresAt) <= new Date()) throw fail(403, 'Guest access has expired');
}

/** '720', 720, '720p' -> '720'; 'auto' -> 'auto'; anything else -> null. */
function normalizeQuality(value) {
  const q = String(value ?? '').trim().toLowerCase().replace(/p$/, '');
  return ['auto', '360', '480', '720', '1080'].includes(q) ? q : null;
}

/**
 * Apply a remote command. Last command wins; result is broadcast to all.
 * opts.tvLocal: command came from the TV screen itself. The TV screen is
 *   only allowed volume / channel / previous-channel / next-show (enforced
 *   in the socket handler); it acts on the TV owner's channels, like a
 *   physical TV.
 * opts.guest: { guestId|id, tvId, name } — temporary guest remote; channel
 *   access is checked as the TV owner.
 * opts.actorName: display name recorded as lastActor (else derived).
 */
async function applyRemoteCommand(userId, tvId, cmd = {}, opts = {}) {
  const tv = await store.getTv(tvId);
  if (!tv) throw fail(404, 'TV not found');

  let actorId; let actorName; let updatedBy = null;
  if (opts.guest) {
    const session = await store.getGuestById(opts.guest.guestId || opts.guest.id);
    assertGuestUsable(session, tvId);
    actorId = tv.ownerId;
    const guestName = session.name || opts.guest.name || '';
    actorName = opts.actorName || (guestName ? `Guest: ${guestName}` : 'Guest');
  } else if (opts.tvLocal) {
    actorId = tv.ownerId;
    actorName = opts.actorName || 'TV';
  } else {
    if (!(await store.hasRemotePermission(tvId, userId))) throw fail(403, 'No remote access to this TV');
    actorId = userId;
    updatedBy = userId;
    if (opts.actorName) actorName = opts.actorName;
    else {
      const actor = await store.findUserById(userId);
      actorName = actor?.name || actor?.email?.split('@')[0] || 'Someone';
    }
  }

  // v10.10: lock modes (owner/kids/party/approve) + per-person
  // permissions (channel/volume/guide/playback/premium/kids-only).
  // Owner + TV screen always pass; locked TV rules unchanged.
  await remoteAccess.authorizeCommand({
    tv, userId, guest: opts.guest, tvLocal: opts.tvLocal, cmd,
  });

  const current = (await store.getPlayback(tvId))
    || { playing: true, volume: 50, muted: false, channelId: null, showId: null, previousChannelId: null };
  // seekTo/restartAt are one-shot (restartShow sets them); every other
  // command clears them so a later volume change doesn't re-seek the TV.
  const patch = { updatedBy, seekTo: null, restartAt: null };
  let action = '';
  let preserveActor = false; // quality reports shouldn't overwrite lastActor

  // Switch channel, remembering where we came from for "previous channel".
  // With no explicit show, the schedule decides what is on now.
  const switchTo = async (channelId, showId) => {
    if (actorId) await requireChannelRole(actorId, channelId, 'viewer');
    const [channel, shows] = await Promise.all([store.getChannel(channelId), store.listShows(channelId)]);
    if (!channel) throw fail(404, 'Channel not found');
    if (current.channelId && current.channelId !== channelId) patch.previousChannelId = current.channelId;
    patch.channelId = channelId;
    patch.playing = true;
    if (showId) {
      // Explicit show pick = on-demand from the start, held until the
      // next programme boundary (same override as restartShow).
      patch.showId = showId;
      patch.seekTo = 0;
      patch.restartAt = new Date().toISOString();
      patch.restartOverrideShowId = showId;
      patch.restartOverrideAt = patch.restartAt;
    } else {
      // Channel change joins the live broadcast at its offset.
      patch.showId = liveBroadcast(channel, shows, new Date()).programme?.showId
        || shows[0]?.id || null;
      patch.restartOverrideShowId = null; patch.restartOverrideAt = null;
    }
    return channel;
  };
  const stepShow = async (delta) => {
    if (!current.channelId) throw fail(400, 'No channel is playing yet');
    const shows = await store.listShows(current.channelId);
    if (!shows.length) throw fail(400, 'This channel has no shows yet');
    const idx = shows.findIndex((s) => s.id === current.showId);
    const target = shows[(idx + delta + shows.length) % shows.length];
    patch.showId = target.id;
    patch.playing = true;
    patch.seekTo = 0;
    patch.restartAt = new Date().toISOString();
    patch.restartOverrideShowId = target.id;
    patch.restartOverrideAt = patch.restartAt;
    return target;
  };

  if (cmd.type === 'selectChannel') {
    const channel = await switchTo(cmd.channelId, cmd.showId);
    action = `changed channel to ${channel.name}`;
  } else if (cmd.type === 'selectShow') {
    const show = await store.getShow(cmd.showId);
    if (!show) throw fail(404, 'Show not found');
    await switchTo(show.channelId, show.id);
    action = `selected ${show.title}`;
  } else if (cmd.type === 'selectChannelNumber') {
    const n = Number(cmd.channelNumber);
    if (!Number.isInteger(n)) throw fail(400, 'Channel number must be a whole number');
    if (!actorId) throw fail(400, 'Pair this TV with your phone first, then add a channel in Admin');
    const channels = await store.listChannelsForUser(actorId);
    const target = channels.find((c) => c.channelNumber === n);
    if (!target) throw fail(404, `No channel ${n}`);
    const channel = await switchTo(target.id);
    action = `changed channel to ${channel.name}`;
  } else if (cmd.type === 'channelUp' || cmd.type === 'channelDown') {
    if (!actorId) throw fail(400, 'Pair this TV with your phone first, then add a channel in Admin');
    const channels = await store.listChannelsForUser(actorId);
    if (!channels.length) throw fail(400, 'No channels yet — create one in Studio');
    const idx = channels.findIndex((c) => c.id === current.channelId);
    const next = channels[(idx + (cmd.type === 'channelUp' ? 1 : -1) + channels.length) % channels.length];
    const channel = await switchTo(next.id);
    action = `changed channel to ${channel.name}`;
  } else if (cmd.type === 'previousChannel') {
    if (!current.previousChannelId || current.previousChannelId === current.channelId) {
      throw fail(400, 'No previous channel yet — change channel once first');
    }
    const channel = await switchTo(current.previousChannelId); // switchTo stores current as the new previous, so Back toggles
    action = `changed channel to ${channel.name}`;
  } else if (cmd.type === 'nextShow') {
    const show = await stepShow(1);
    action = `next show: ${show.title}`;
  } else if (cmd.type === 'previousShow') {
    const show = await stepShow(-1);
    action = `previous show: ${show.title}`;
  } else if (['setQuality', 'quality', 'set_quality', 'changeQuality'].includes(cmd.type)) {
    const quality = normalizeQuality(cmd.quality);
    if (!quality) throw fail(400, 'Quality must be auto, 360, 480, 720 or 1080');
    patch.quality = quality;
    action = quality === 'auto' ? 'quality auto' : `quality ${quality}p`;
  } else if (['restartShow', 'restart', 'restart_show'].includes(cmd.type)) {
    if (!current.channelId || !current.showId) throw fail(400, 'No show is playing yet');
    const now = new Date();
    patch.playing = true;
    patch.seekTo = 0;
    patch.restartAt = now.toISOString();
    // Scheduled channels: remember the restart so the schedule tick does
    // not immediately switch/seek away. The override holds until the next
    // scheduled boundary (a schedule "now" starting after restartAt),
    // when the tick clears it and follows the schedule again.
    patch.restartOverrideShowId = current.showId;
    patch.restartOverrideAt = now.toISOString();
    action = 'restarted show';
  } else if (['reportQuality', 'report_quality'].includes(cmd.type)) {
    const quality = normalizeQuality(cmd.quality ?? cmd.actualQuality);
    if (!quality) throw fail(400, 'Quality must be auto, 360, 480, 720 or 1080');
    patch.actualQuality = quality;
    preserveActor = true;
    action = current.lastAction || '';
  } else if (cmd.type === 'showGuide') { patch.guideOn = true; action = 'opened guide'; }
  else if (cmd.type === 'hideGuide') { patch.guideOn = false; action = 'closed guide'; }
  else if (['play', 'pause', 'togglePlay'].includes(cmd.type)) {
    patch.playing = cmd.type === 'play' ? true
      : cmd.type === 'pause' ? false : !current.playing;
    action = patch.playing ? 'pressed play' : 'paused';
    if (patch.playing && current.channelId && !current.restartOverrideShowId) {
      // Resume = back to the live edge (TV + phone consistent), even
      // if a programme boundary passed while paused.
      const [channel, shows] = await Promise.all([
        store.getChannel(current.channelId), store.listShows(current.channelId),
      ]);
      const prog = channel ? liveBroadcast(channel, shows, new Date()).programme : null;
      if (prog?.showId) patch.showId = prog.showId;
    }
  }
  else if (['mute', 'unmute', 'toggleMute', 'volume', 'volumeUp', 'volumeDown'].includes(cmd.type)) {
    // v10 exact volume: integer 0-100, exact 5% steps, mute remembers
    // the level, volume-up unmutes. Single maths in v10.js so remote,
    // TV OSD, mobile and voice always agree.
    const next = v10.applyVolumeCommand(current, cmd);
    patch.volume = next.volume; patch.muted = next.muted; patch.prevVolume = next.prevVolume;
    action = next.muted ? 'muted' : `volume ${next.volume}%`;
  } else throw fail(400, `Unknown remote command: ${cmd.type}`);

  if (preserveActor) {
    patch.lastActorName = current.lastActorName || null;
    patch.lastAction = current.lastAction || null;
    patch.updatedBy = current.updatedBy || null;
  } else {
    patch.lastActorName = actorName;
    patch.lastAction = action;
  }
  await store.setPlayback(tvId, patch);
  if (!preserveActor) {
    await remoteAccess.audit({
      tvId, actorId: updatedBy || null, actorName,
      guestId: opts.guest ? (opts.guest.guestId || opts.guest.id) : null,
      action, command: cmd.type, kind: 'command',
    });
  }
  return emitPlayback(tvId);
}

/* ---------- health / auth ---------- */
// Tiny keep-alive endpoint for the GitHub Actions pinger (v5.2): no DB,
// no auth, no logging — just enough inbound traffic to stop Render's
// free tier spinning the service down after ~15 idle minutes.
app.get('/api/ping', (_req, res) => {
  noteWakePing();
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true });
});

app.get('/api/ready', (_req, res) => {
  const ready = dbReady && !dbDegraded();
  res.status(ready ? 200 : 503).json({ ready, version: VERSION, degraded: dbDegraded() });
});
app.get('/api/legal', (_req, res) => res.json({
  updated: LEGAL_UPDATED, contactEmail: contactEmail() || null,
  pages: ['/terms', '/privacy', '/cookies'],
}));
const securityTxt = (_req, res) => {
  const contact = contactEmail();
  res.set('Content-Type', 'text/plain; charset=utf-8');
  res.send([
    contact ? `Contact: mailto:${contact}` : '# Contact: set CONTACT_EMAIL on the server',
    `Expires: ${new Date(Date.now() + 365 * 86400000).toISOString()}`,
    'Preferred-Languages: en',
    `Canonical: ${appUrl()}/.well-known/security.txt`,
    '',
  ].join('\n'));
};
app.get('/.well-known/security.txt', securityTxt);
app.get('/security.txt', securityTxt);
app.get('/robots.txt', (_req, res) => {
  res.set('Content-Type', 'text/plain; charset=utf-8');
  res.send('User-agent: *\nDisallow: /api/\nDisallow: /admin\n');
});

app.get('/api/health', (_req, res) => res
  // 503 while DB init/seed is still running so callers wait for ready;
  // 200 once ready OR degraded (degraded body explains itself).
  .status(dbReady || dbDegraded() ? 200 : 503)
  .json({
  ytSyncMinutes: syncIntervalMinutes(),
  ok: dbReady && !dbDegraded(), initializing: !dbReady && !dbDegraded(), degraded: dbDegraded(), db: store.dbState(),
  dbSaver: {
    enabled: dbSaver.saverEnabled(),
    jobs: jobScheduler.status(),
    analytics: analyticsBuffer.status(),
    neonFree: dbSaver.NEON_FREE,
  },
  mode: store.mode,
  hosting: hostingInfo(),
  mediaStorage: mediaStorage.status(),
  security: { headers: true, rateLimiting: true, pinLockout: true, legal: ['/terms', '/privacy', '/cookies'] },
  sourceTypes: SOURCE_TYPES,
  youtubeSearch: !!process.env.YOUTUBE_API_KEY,
  emailConfigured: emailConfigured(),
  emailProvider: emailProvider(),
  pushConfigured: pushSender.configured(),
  features: { guideV7: true, catchUpDays: CATCHUP_DAYS, autoProgramming: true, voiceAssistant: true, mobileLiveLocked: true, adminV8: true, unifiedLiveClock: true, logoOverlay: true, globalSettings: true, adminV9: true, premium: true, promoCodes: true, leave: true, rota: true, payroll: true, onboarding: true, knowledgeBase: true, meetings: true, staffFiles: true, homepageOffers: true, faceClock: true, clockInGate: true, aiChannelGenerator: true, aiAutoFill: true, uploaderStudio: true, notificationControls: true, exactVolume: true, aiExtras: true, aiWhatToWatch: true, aiSubtitles: true, aiChannelHealth: true, aiBestTime: true, aiTitleFixer: true, aiLinkChecker: true, aiPlaylistChannels: true, aiStaffScheduler: true, dbQuotaSaver: true, gracefulDegradation: true, mediaRefs: true, awsReady: true, mediaObjectStorage: mediaStorage.configured(), smartAiChannel: true, aiBrain: true, smartScoring: true, seriesOrder: true, logoMaker: true, nameWriter: true, aiAutoRefresh: true, premiumBuilder: true, cricketLive: true, takeover: true, trailerMaker: true, adSystem: true, adSkip: true, catchupPreviews: true, backgroundPlayPremium: true, liveInfoBox: true, advancedRemote: true, deviceManager: true, remotePermissions: true, lockModes: true, multiTv: true, remoteScenes: true, findMyRemote: true, touchpadRemote: true, remoteHealth: true, remoteSecurity: true, aiEmployees: true, advanceUxV111: true, v112Fixes: true, seriesDailyFlow: true, r2ImagesOnly: true, r2FreeTierGuard: true, adFreePromo: true, liveScoreAnySport: true, onboardingV1143: true, sportScoreFree: true, performanceV1145: true, backendSecurityV1146: true, inAppDialogsV1147: true, geminiImageConfigured: !!process.env.GEMINI_API_KEY, glassDesignV1147: true, lockScreenScoreV1148: true, youtubeAdsV1149: true, imageAudioAdsV1149: true, pinEyeKeypadV1149: true, scorePinV1149: true, deviceUploadV1149: true, adminAdsV1149: true, advertisePcNavV1149: true, faceSelfHostedV1149: true, versionsV1149: true, staffFilesV1149: true, billsFinanceV1149: true, idCardQrV1149: true, taskMembersV1149: true, premiumPackagesV1149: true, premiumChatV1149: true, staffFilesShareV1149: true, googleSignIn: !!process.env.GOOGLE_CLIENT_ID, turnstile: !!process.env.TURNSTILE_SECRET_KEY, adminTwoFactor: true, slowQueryReport: true, autoDeployReady: true, securityHeaders: true, apiProtection: true, legalPages: true },
  stripeConfigured: adminV9.stripeConfigured(),
  version: VERSION, flags: adminV8.flags(),
  ai: v105.aiStatus(),
  wake: { ...wakeStats, uptimeSec: Math.round(process.uptime()) },
  logoOverlayMode: adminV8.settings().features.logoOverlay,
}));

/* ---------- v10.2 cached media references (egress saver) ---------- */
function sendMedia(req, res, value) {
  if (!value) return res.status(404).json({ error: 'Media not found' });
  if (!dbSaver.isDataUrl(value)) {
    // Redirect to an R2-hosted image: browser GET = 1 Class B op.
    if (/r2\.dev|r2\.cloudflarestorage\.com|\/setupbox\//.test(value)) {
      r2Usage.recordServerClassB(1);
    }
    return res.redirect(302, value);
  }
  const decoded = dbSaver.decodeDataUrl(value);
  if (!decoded) return res.status(404).json({ error: 'Media not found' });
  const etag = `"${mediaRefs.versionOf(value)}-${decoded.buffer.length}"`;
  res.set({
    'Content-Type': decoded.contentType,
    'Cache-Control': 'public, max-age=31536000, immutable',
    ETag: etag, 'Accept-Ranges': 'bytes',
  });
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), decoded.buffer.length - 1)
      : decoded.buffer.length - 1;
    if (start > end) return res.status(416).end();
    res.status(206).set({
      'Content-Range': `bytes ${start}-${end}/${decoded.buffer.length}`,
      'Content-Length': end - start + 1,
    });
    return res.end(decoded.buffer.subarray(start, end + 1));
  }
  res.set('Content-Length', decoded.buffer.length);
  return res.end(decoded.buffer);
}
app.get('/api/media/channel/:id/logo', wrap(async (req, res) => {
  const ch = await store.getChannel(req.params.id);
  return sendMedia(req, res, ch?.logoUrl || '');
}));
app.get('/api/media/channel/:id/overlay', wrap(async (req, res) => {
  const ch = await store.getChannel(req.params.id);
  const resolved = ch ? v81.resolveLogoOverlay(ch, adminV8.settings().features.logoOverlay) : null;
  return sendMedia(req, res, resolved?.mediaUrl || '');
}));
app.get('/api/media/user/:id/avatar', wrap(async (req, res) => {
  const u = await store.findUserById(req.params.id);
  return sendMedia(req, res, u?.avatarUrl || '');
}));
app.get('/api/media/show/:id/poster', wrap(async (req, res) => {
  const show = await store.getShow(req.params.id);
  return sendMedia(req, res, show?.posterUrl || '');
}));
app.get('/api/media/show/:id/source', wrap(async (req, res) => {
  const show = await store.getShow(req.params.id);
  return sendMedia(req, res, show?.sourceUrl || '');
}));
app.get('/api/media/generic/:collection/:id/:field', wrap(async (req, res) => {
  const { collection, id, field } = req.params;
  const allowed = ['banners', 'staff_messages', 'staff_files', 'global_settings'];
  if (!allowed.includes(collection)) throw fail(404, 'Media not found');
  if (!mediaRefs.PUBLIC_COLLECTIONS.has(collection)
    && !mediaRefs.verifySign(collection, id, field, req.query.t)) {
    throw fail(403, 'Media link expired or invalid');
  }
  const row = await store.v8Get(collection, id);
  let value = row;
  for (const part of field.split('.')) value = value?.[part];
  return sendMedia(req, res, typeof value === 'string' ? value : '');
}));

/* ---------- v10.2 admin DB quota-saver / storage / cleanup ---------- */
app.get('/api/admin/db-saver', auth, requirePermission('health.view'), wrap(async (_req, res) => {
  const storage = await store.storageReport().catch((e) => ({ error: e.friendly || e.message }));
  res.json({
    version: VERSION, saverEnabled: dbSaver.saverEnabled(),
    db: store.dbState(), jobs: jobScheduler.status(),
    analytics: analyticsBuffer.status(), storage,
    neonFree: dbSaver.NEON_FREE,
    guidance: [
      'Neon free: 100 CU-hours/month, 1GB storage, 5GB egress. Compute suspends when exceeded; data is not deleted.',
      'Saver mode: background jobs batched, analytics aggregated, pool max 3 with 10s idle close, media served via cached references.',
      'Keep only this one service always-awake on Render free (750 instance-hours/month).',
      'If quota is exceeded: Neon console -> check which quota -> upgrade to Launch to restore immediately, or wait for the monthly reset.',
    ],
  });
}));
app.post('/api/admin/db-saver/cleanup', auth, requirePermission('health.view'), wrap(async (req, res) => {
  const clampDays = (v, d) => Math.max(1, Math.min(3650, Number(v) || d));
  const result = await store.cleanupOld({
    analyticsDays: clampDays(req.body?.analyticsDays, 90),
    auditDays: clampDays(req.body?.auditDays, 180),
    announcementDays: clampDays(req.body?.announcementDays, 90),
    chatAttachmentDays: clampDays(req.body?.chatAttachmentDays, 90),
  });
  await logAdmin(req, 'db.cleanup', 'database', 'retention', result).catch(() => {});
  res.json({ ok: true, result });
}));

/* ---------- v11.4.0 Admin Security + R2 images ---------- */
const requireHealthOrSecurity = (req, _res, next) => {
  const u = staffUser(req);
  if (hasPermission(u, 'health.view') || hasPermission(u, 'security.manage')) return next();
  return next(fail(403, 'You do not have permission: health.view', 'permission_denied'));
};
app.get('/api/admin/health/slow-queries', auth, requireHealthOrSecurity, wrap(async (_req, res) => {
  res.json({ ok: true, ...v1146.slowStats.summary() });
}));
app.get('/api/admin/security/overview', auth, requireHealthOrSecurity, wrap(async (_req, res) => {
  const ev = security.events();
  const count = (t) => ev.filter((e) => e.type === t).length;
  res.json({
    version: VERSION,
    headers: security.headersStatus(),
    r2: mediaStorage.adminStatus(),
    r2Usage: await r2UsageSummary().catch(() => null),
    rateLimits: security.rateLimitStats(),
    counts: {
      failedLogins: count('login_failed'), newDeviceLogins: count('login_new_device'),
      pinFailures: count('pin_failed'), pinLockouts: count('pin_lockout'),
      rateLimited: count('rate_limited'),
    },
    activePinLockouts: security.activePinLockouts(),
    recentFailedLogins: ev.filter((e) => e.type === 'login_failed').slice(0, 10),
    recentEvents: ev.slice(0, 15),
    audit: await store.listAdminAudit(10).catch(() => []),
    note: 'Counters/events are since server start (single container). Full staff actions are in the Audit log tab.',
  });
}));
// 1x1 transparent PNG probe (admin-only). Proves bucket+keys+public URL.
const R2_PROBE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
app.post('/api/admin/media/r2-test', auth, requireSuperAdmin, wrap(async (req, res) => {
  const url = await mediaStorage.uploadImageDataUrl(R2_PROBE_PNG, 'health-check', { force: true });
  await logAdmin(req, 'media.r2_test', 'media', 'r2', { url }).catch(() => {});
  res.json({ ok: true, url, r2: mediaStorage.adminStatus(), message: 'Test image uploaded to R2. Open the URL to confirm it is public.' });
}));
app.post('/api/admin/media/migrate-images', auth, requireSuperAdmin, wrap(async (req, res) => {
  const report = await migrateDbImagesToR2(store, { maxImages: req.body?.maxImages });
  await logAdmin(req, 'media.migrate_images_r2', 'media', 'r2', {
    moved: report.moved, failed: report.failed, remaining: report.remaining,
  }).catch(() => {});
  res.json({ ok: true, report, r2: mediaStorage.adminStatus() });
}));

/* v11.4.1 R2 free-tier guard: usage bars data, settings, manual check,
 * and the batched browser Class B estimate beacon. */
app.get('/api/admin/media/r2-usage', auth, requireHealthOrSecurity, wrap(async (_req, res) => {
  res.json({ ok: true, r2: mediaStorage.adminStatus(), usage: await r2UsageSummary() });
}));
app.put('/api/admin/media/r2-usage/settings', auth, requireSuperAdmin, wrap(async (req, res) => {
  const settings = await r2Usage.updateSettings(req.body || {});
  await logAdmin(req, 'media.r2_guard_settings', 'media', 'r2', settings).catch(() => {});
  await r2Usage.evaluateAlerts().catch(() => []);
  res.json({ ok: true, settings, usage: await r2UsageSummary(),
    message: 'R2 free-tier guard settings saved.' });
}));
app.post('/api/admin/media/r2-usage/check', auth, requireSuperAdmin, wrap(async (req, res) => {
  const result = await r2Usage.dailyCheck({ force: true });
  await logAdmin(req, 'media.r2_usage_check', 'media', 'r2',
    { alerts: result.alerts.length }).catch(() => {});
  res.json({ ok: true, alertsCreated: result.alerts.length,
    usage: await r2UsageSummary(),
    message: result.alerts.length
      ? `${result.alerts.length} R2 free-tier alert(s) sent to the super admin.`
      : 'R2 usage checked — no new threshold crossed.' });
}));
// Browser <img> loads from the R2 public host are Class B ops the server
// cannot see; the client beacons one batched count/min (r2Views.js).
// Count-only, capped, memory-aggregated — no DB write per request.
const r2ViewsRateLimit = security.createRateLimiter({ name: 'r2-views', windowMs: 60 * 1000, max: 120 });
app.post('/api/media/r2-views', r2ViewsRateLimit, (req, res) => {
  const counted = r2Usage.noteBrowserViews(req.body?.count);
  res.json({ ok: true, counted });
});


/* ---------- v11.4.6: Google Sign-In, Turnstile, admin TOTP 2FA ---------- */
const turnstileCheck = async (req) => {
  await v1146.verifyTurnstile(req.body?.turnstileToken, {
    remoteip: security.clientIp(req),
  });
};
/** Shared post-password/Google login: session notes, new-device
 *  notices, uploader grandfathering, then the real session token.
 *  Callers must have already passed password/Google AND 2FA (if on). */
async function finishLogin(found, req, res, extra = {}) {
  let user = await ensureAdminRole(found);
  const label = deviceLabel(req.headers['user-agent']);
  const { sessions, isNewDevice, entry } = security.noteLoginSession(user.staffMeta, req, label);
  const notices = Array.isArray(user.staffMeta?.securityNotices) ? user.staffMeta.securityNotices : [];
  if (isNewDevice) {
    security.recordEvent('login_new_device', { userId: user.id, email: user.email, device: label, ip: entry.ip });
    notices.unshift({
      id: `nd-${Date.now()}`, type: 'new_device', at: new Date().toISOString(),
      message: `New device signed in: ${label}${entry.ip ? ` (${entry.ip})` : ''}. If this was not you, change your password and use Profile → Log out everywhere.`,
    });
  }
  user = (await store.updateUser(user.id, {
    staffMeta: {
      ...(user.staffMeta || {}), lastLoginAt: new Date().toISOString(),
      lastCountry: String(req.headers['cf-ipcountry'] || req.headers['x-vercel-ip-country'] || (user.staffMeta || {}).lastCountry || 'Unknown'),
      lastDevice: label, lastIp: entry.ip, sessions,
      securityNotices: notices.slice(0, 10),
    },
  }).catch(() => null)) || user;
  if (isNewDevice && emailConfigured()) {
    sendLinkEmail(user.email, 'New device signed in to Telnexa',
      `${appUrl()}/profile`,
      `A new device (${label}) just signed in to your Telnexa account. If this was not you, open Profile, change your password and tap "Log out everywhere".`)
      .catch(() => {});
  }
  if (isNewDevice) {
    sendPushToUsers([user.id], {
      title: 'New device signed in', body: `${label} signed in to your Telnexa account.`,
      url: '/profile', tag: 'security-new-device',
    }, 'announcements').catch(() => {});
  }
  user = await ensureUploader(user);
  return res.json({ token: sign(user), user: publicUser(user),
    verificationRequired: !user.emailVerified, newDevice: isNewDevice, ...extra });
}
/** If 2FA is on, password/Google alone never yields a session: return
 *  a 5-minute challenge token (type:'2fa', rejected by auth()). */
function twoFactorGate(user, res) {
  if (!user.totpEnabled) return false;
  const challengeToken = jwt.sign(
    { sub: user.id, type: '2fa', ver: Number(user.tokenVersion) || 0 },
    JWT_SECRET, { expiresIn: '5m' });
  res.json({ twoFactorRequired: true, challengeToken });
  return true;
}

app.post('/api/auth/google', authRateLimit, wrap(async (req, res) => {
  const claims = await v1146.verifyGoogleIdToken(req.body?.credential);
  let user = await store.findUserByEmail(claims.email);
  if (user && user.googleSub && user.googleSub !== claims.sub) {
    throw fail(403, 'This email is linked to a different Google account', 'google_mismatch');
  }
  if (!user) {
    const invite = isAdminEmail(claims.email)
      ? null : await store.findEmployeeInviteByEmail(claims.email).catch(() => null);
    if (!adminV8.flagOn('registrations') && !invite && !isAdminEmail(claims.email)) {
      throw fail(503, 'New registrations are currently turned off by the admin', 'feature_disabled');
    }
    user = await store.createUser({
      email: claims.email, name: claims.name || '',
      // Random unusable password: Google users set one via forgot-password.
      passwordHash: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10),
      // Role is NEVER taken from the client or Google profile.
      role: isAdminEmail(claims.email) ? 'super_admin' : (invite ? 'employee' : 'user'),
      staffPermissions: invite ? normalizePermissions(invite.permissions) : null,
      staffPreset: invite ? (invite.preset || null) : null,
      captionsEnabled: adminV8.settings().defaults.captions,
      theme: { mode: adminV8.settings().defaults.themeMode, accent: adminV8.settings().defaults.accent },
      emailVerified: true, googleSub: claims.sub,
      staffMeta: { termsAcceptedAt: new Date().toISOString(), termsVersion: LEGAL_UPDATED, signupVia: 'google' },
    });
    if (invite) await store.deleteEmployeeInvite(invite.id).catch(() => {});
  } else if (!user.googleSub || !user.emailVerified) {
    user = (await store.updateUser(user.id,
      { googleSub: claims.sub, emailVerified: true })) || user;
  }
  if (user.banned) throw fail(403, 'This account has been suspended', 'account_banned');
  if (twoFactorGate(user, res)) return undefined;
  return finishLogin(user, req, res, { via: 'google' });
}));

app.post('/api/auth/2fa/verify', authRateLimit, wrap(async (req, res) => {
  let payload;
  try { payload = jwt.verify(String(req.body?.challengeToken || ''), JWT_SECRET); }
  catch { throw fail(401, 'Login challenge expired — please log in again', 'twofa_expired'); }
  if (payload.type !== '2fa') throw fail(401, 'Invalid login challenge', 'twofa_invalid');
  const user = await store.findUserById(payload.sub);
  if (!user || !user.totpEnabled) throw fail(401, 'Two-factor is not enabled for this account');
  if ((Number(payload.ver) || 0) !== (Number(user.tokenVersion) || 0)) {
    throw fail(401, 'Session has been signed out — please log in again');
  }
  if (user.banned) throw fail(403, 'This account has been suspended', 'account_banned');
  const lockKey = `2fa:${user.id}`;
  const lockedFor = security.pinLockRemaining(lockKey);
  if (lockedFor) {
    res.set('Retry-After', String(lockedFor));
    throw fail(429, `Too many wrong codes — try again in ${Math.ceil(lockedFor / 60)} minute(s)`, 'twofa_locked');
  }
  const code = String(req.body?.code || '').trim();
  let ok = v1146.verifyTotp(user.totpSecret, code);
  if (!ok) {
    const remaining = v1146.consumeBackupCode(user.totpBackupHashes, code);
    if (remaining) {
      ok = true;
      await store.updateUser(user.id, { totpBackupHashes: remaining });
      security.recordEvent('twofa_backup_used', { userId: user.id, email: user.email });
    }
  }
  if (!ok) {
    const { lockedForSec } = security.pinFailed(lockKey);
    security.recordEvent('twofa_failed', { userId: user.id, email: user.email, ip: security.maskIp(security.clientIp(req)) });
    if (lockedForSec) {
      res.set('Retry-After', String(lockedForSec));
      throw fail(429, 'Two-factor locked for 15 minutes after 5 wrong codes', 'twofa_locked');
    }
    throw fail(401, 'Wrong code — check your authenticator app and try again', 'twofa_wrong');
  }
  security.pinSucceeded(lockKey);
  return finishLogin(user, req, res);
}));

app.post('/api/auth/register', authRateLimit, wrap(async (req, res) => {
  const { email, password, name, agreeTerms } = req.body || {};
  await turnstileCheck(req);
  if (!email || !password) throw fail(400, 'Email and password are required');
  const safeName = v1146.assertSafeName(name || '', 'Name');
  validatePasswordStrength(password);
  if (agreeTerms !== true) {
    throw fail(400, 'Please agree to the Terms & Conditions and Privacy Policy to create an account', 'terms_required');
  }
  const normalizedEmail = String(email).trim().toLowerCase();
  if (await store.findUserByEmail(normalizedEmail)) throw fail(409, 'That email is already registered');
  // v6.1: a pending employee invite for this email makes the new
  // account an employee with the invited permission toggles.
  const invite = isAdminEmail(normalizedEmail)
    ? null : await store.findEmployeeInviteByEmail(normalizedEmail).catch(() => null);
  if (!adminV8.flagOn('registrations') && !invite && !isAdminEmail(normalizedEmail)) {
    throw fail(503, 'New registrations are currently turned off by the admin', 'feature_disabled');
  }
  const created = await store.createUser({
    email: normalizedEmail, name: safeName,
    passwordHash: await bcrypt.hash(password, 10),
    role: isAdminEmail(normalizedEmail) ? 'super_admin' : (invite ? 'employee' : 'user'),
    staffPermissions: invite ? normalizePermissions(invite.permissions) : null,
    staffPreset: invite ? (invite.preset || null) : null,
    // Admin defaults for new accounts (user can change later).
    captionsEnabled: adminV8.settings().defaults.captions,
    theme: {
      mode: adminV8.settings().defaults.themeMode,
      accent: adminV8.settings().defaults.accent,
    },
    emailVerified: false,
    staffMeta: { termsAcceptedAt: new Date().toISOString(), termsVersion: LEGAL_UPDATED },
  });
  if (invite) await store.deleteEmployeeInvite(invite.id).catch(() => {});
  const { user, emailSent } = await issueVerification(created);
  res.status(201).json({
    token: sign(user), user: publicUser(user),
    verificationRequired: true, emailSent,
  });
}));

app.post('/api/auth/login', authRateLimit, wrap(async (req, res) => {
  const { email, password } = req.body || {};
  await turnstileCheck(req);
  const found = email && await store.findUserByEmail(String(email).trim().toLowerCase());
  if (!found || !(await bcrypt.compare(password || '', found.passwordHash))) {
    security.recordEvent('login_failed', {
      email: String(email || '').trim().toLowerCase().slice(0, 80),
      ip: security.maskIp(security.clientIp(req)),
      device: deviceLabel(req.headers['user-agent']),
    });
    throw fail(401, 'Wrong email or password');
  }
  if (found.banned) throw fail(403, 'This account has been suspended', 'account_banned');
  if (twoFactorGate(found, res)) return undefined;
  return finishLogin(found, req, res);
}));

app.post('/api/auth/verify-email', authRateLimit, wrap(async (req, res) => {
  const token = String(req.body?.token || '');
  if (!token) throw fail(400, 'Verification token is required');
  const user = await store.findUserByVerificationHash(hashToken(token));
  if (!user) throw fail(400, 'That verification link is invalid — request a new one');
  if (user.verificationExpiresAt && new Date(user.verificationExpiresAt) <= new Date()) {
    throw fail(400, 'That verification link has expired — request a new one');
  }
  const updated = await store.updateUser(user.id, {
    emailVerified: true, verificationTokenHash: null, verificationExpiresAt: null,
  });
  res.json({ ok: true, verified: true, user: publicUser(updated) });
}));

app.post('/api/auth/resend-verification', auth, authRateLimit, wrap(async (req, res) => {
  if (req.dbUser.emailVerified) return res.json({ ok: true, alreadyVerified: true, emailSent: false });
  const { emailSent } = await issueVerification(req.dbUser);
  res.json({ ok: true, verificationRequired: true, emailSent });
}));

app.post('/api/auth/forgot-password', authRateLimit, wrap(async (req, res) => {
  await turnstileCheck(req);
  // Always ok:true so this cannot be used to probe registered emails.
  const email = String(req.body?.email || '').trim().toLowerCase();
  const user = email && await store.findUserByEmail(email);
  if (user) {
    const token = newToken();
    await store.updateUser(user.id, {
      resetTokenHash: hashToken(token),
      resetExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    await sendLinkEmail(
      user.email, 'Reset your Telnexa password',
      `${appUrl()}/reset-password?token=${token}`,
      'Someone asked to reset the password for this Telnexa account. The link expires in 1 hour.',
    );
  }
  res.json({ ok: true });
}));

app.post('/api/auth/reset-password', authRateLimit, wrap(async (req, res) => {
  const token = String(req.body?.token || '');
  if (!token) throw fail(400, 'Reset token is required');
  const newPassword = validatePasswordStrength(req.body?.newPassword);
  const user = await store.findUserByResetHash(hashToken(token));
  if (!user) throw fail(400, 'That reset link is invalid — request a new one');
  if (user.resetExpiresAt && new Date(user.resetExpiresAt) <= new Date()) {
    throw fail(400, 'That reset link has expired — request a new one');
  }
  await store.updateUser(user.id, {
    passwordHash: await bcrypt.hash(newPassword, 10),
    resetTokenHash: null, resetExpiresAt: null,
    tokenVersion: (Number(user.tokenVersion) || 0) + 1, // sign out everywhere
  });
  res.json({ ok: true });
}));

/* ---------- profile ---------- */
app.get('/api/profile', auth, wrap(async (req, res) => res.json({ user: publicUser(req.dbUser) })));

app.patch('/api/profile', auth, wrap(async (req, res) => {
  const patch = {};
  if (req.body?.name !== undefined && req.body.name !== null) {
    patch.name = v1146.assertSafeName(req.body.name, 'Name');
  }
  const avatar = req.body?.avatar_url !== undefined ? req.body.avatar_url : req.body?.avatarUrl;
  if (avatar !== undefined && avatar !== null) {
    patch.avatarUrl = validateImageField(avatar, 'Avatar');
    if (patch.avatarUrl === KEEP_EXISTING_MEDIA) patch.avatarUrl = req.dbUser.avatarUrl || '';
  }
  const captions = req.body?.captionsEnabled !== undefined
    ? req.body.captionsEnabled : req.body?.captions_enabled;
  if (captions !== undefined) {
    if (typeof captions !== 'boolean') throw fail(400, 'captionsEnabled must be true or false');
    patch.captionsEnabled = captions;
  }
  const user = await store.updateUser(req.user.id, patch);
  res.json({ user: publicUser(user) });
}));


/* ---------- v11.3 Studio/Advertise access PIN ---------- */
const validPin = (p) => /^\d{4,6}$/.test(String(p || ''));
app.get('/api/profile/pin', auth, wrap(async (req, res) => {
  res.json({ hasPin: !!req.dbUser.accessPinHash });
}));
app.post('/api/profile/pin', auth, pinRateLimit, wrap(async (req, res) => {
  const { password, pin } = req.body || {};
  if (!validPin(pin)) throw fail(400, 'PIN must be 4 to 6 digits');
  if (!(await bcrypt.compare(String(password || ''), req.dbUser.passwordHash))) {
    throw fail(401, 'Account password is wrong');
  }
  const user = await store.updateUser(req.user.id, { accessPinHash: await bcrypt.hash(String(pin), 10) });
  res.json({ ok: true, hasPin: true, user: publicUser(user), message: 'PIN saved. Studio and Advertise now ask for this PIN.' });
}));
app.delete('/api/profile/pin', auth, pinRateLimit, wrap(async (req, res) => {
  if (!(await bcrypt.compare(String(req.body?.password || ''), req.dbUser.passwordHash))) {
    throw fail(401, 'Account password is wrong');
  }
  const user = await store.updateUser(req.user.id, { accessPinHash: null });
  res.json({ ok: true, hasPin: false, user: publicUser(user), message: 'PIN removed.' });
}));
app.post('/api/profile/pin/verify', auth, pinRateLimit, wrap(async (req, res) => {
  if (!req.dbUser.accessPinHash) throw fail(409, 'No PIN set yet — set one in Profile', 'pin_not_set');
  const lockedFor = security.pinLockRemaining(req.user.id);
  if (lockedFor) {
    res.set('Retry-After', String(lockedFor));
    throw fail(429, `PIN locked after too many wrong tries — try again in ${Math.ceil(lockedFor / 60)} minute(s)`, 'pin_locked');
  }
  if (!(await bcrypt.compare(String(req.body?.pin || ''), req.dbUser.accessPinHash))) {
    const { fails, lockedForSec } = security.pinFailed(req.user.id);
    security.recordEvent('pin_failed', { userId: req.user.id, email: req.dbUser.email, ip: security.maskIp(security.clientIp(req)) });
    if (lockedForSec) {
      res.set('Retry-After', String(lockedForSec));
      throw fail(429, 'PIN locked for 15 minutes after 5 wrong tries', 'pin_locked');
    }
    throw fail(401, `Wrong PIN (${security.PIN_MAX_FAILS - fails} tries left before a 15-minute lock)`);
  }
  security.pinSucceeded(req.user.id);
  res.json({ ok: true, unlocked: true });
}));

/* ---------- v11.4.6 admin TOTP 2FA (opt-in, staff only) ---------- */
const requireStaffFor2fa = (req) => {
  if (!isStaff(staffUser(req))) {
    throw fail(403, 'Two-factor setup is for admin/staff accounts', 'staff_only');
  }
};
app.get('/api/profile/2fa', auth, wrap(async (req, res) => {
  res.json({ enabled: !!req.dbUser.totpEnabled,
    backupCodesLeft: (req.dbUser.totpBackupHashes || []).length,
    staff: isStaff(staffUser(req)) });
}));
app.post('/api/profile/2fa/setup', auth, authRateLimit, wrap(async (req, res) => {
  requireStaffFor2fa(req);
  if (req.dbUser.totpEnabled) throw fail(409, 'Two-factor is already on — turn it off first to re-enrol');
  if (!(await bcrypt.compare(String(req.body?.password || ''), req.dbUser.passwordHash))) {
    throw fail(401, 'Account password is wrong');
  }
  const secret = v1146.generateTotpSecret();
  // Pending secret only: nothing is enforced until confirm succeeds,
  // so starting setup can never lock the owner out.
  await store.updateUser(req.user.id, { totpSecret: secret, totpEnabled: false });
  res.json({ ok: true, secret, otpauthUrl: v1146.otpauthUrl({ secret, email: req.dbUser.email }),
    message: 'Scan the QR with Google Authenticator/Authy, then enter the 6-digit code to turn 2FA on.' });
}));
app.post('/api/profile/2fa/confirm', auth, authRateLimit, wrap(async (req, res) => {
  requireStaffFor2fa(req);
  if (!req.dbUser.totpSecret || req.dbUser.totpEnabled) {
    throw fail(409, 'Start two-factor setup first');
  }
  if (!v1146.verifyTotp(req.dbUser.totpSecret, req.body?.code)) {
    throw fail(401, 'Wrong code — check your authenticator app and try again', 'twofa_wrong');
  }
  const backupCodes = v1146.generateBackupCodes(8);
  const user = await store.updateUser(req.user.id, {
    totpEnabled: true, totpBackupHashes: backupCodes.map(v1146.hashBackupCode),
  });
  security.recordEvent('twofa_enabled', { userId: user.id, email: user.email });
  res.json({ ok: true, enabled: true, backupCodes, user: publicUser(user),
    message: 'Two-factor is ON. Save these backup codes somewhere safe — they are shown only once.' });
}));
app.post('/api/profile/2fa/disable', auth, authRateLimit, wrap(async (req, res) => {
  if (!req.dbUser.totpEnabled) throw fail(409, 'Two-factor is not on');
  if (!(await bcrypt.compare(String(req.body?.password || ''), req.dbUser.passwordHash))) {
    throw fail(401, 'Account password is wrong');
  }
  const code = String(req.body?.code || '').trim();
  const okCode = v1146.verifyTotp(req.dbUser.totpSecret, code)
    || !!v1146.consumeBackupCode(req.dbUser.totpBackupHashes, code);
  if (!okCode) throw fail(401, 'Enter a valid authenticator or backup code to turn 2FA off', 'twofa_wrong');
  const user = await store.updateUser(req.user.id,
    { totpEnabled: false, totpSecret: null, totpBackupHashes: [] });
  security.recordEvent('twofa_disabled', { userId: user.id, email: user.email });
  res.json({ ok: true, enabled: false, user: publicUser(user) });
}));
/* Super admin resets ANOTHER staff member's 2FA (lost phone). Own
 * account cannot be reset this way — use a backup code, so a stolen
 * super-admin session alone cannot strip its own second factor. */
app.post('/api/admin/users/:id/2fa/reset', auth, requireSuperAdmin, wrap(async (req, res) => {
  if (req.params.id === req.user.id) {
    throw fail(400, 'You cannot reset your own 2FA here — log in with a backup code, then turn it off in Profile');
  }
  const target = await store.findUserById(req.params.id);
  if (!target) throw fail(404, 'User not found');
  await store.updateUser(target.id, { totpEnabled: false, totpSecret: null, totpBackupHashes: [] });
  await logAdmin(req, 'user.twofa_reset', 'user', target.id, { email: target.email }).catch(() => {});
  security.recordEvent('twofa_reset_by_admin', { userId: target.id, email: target.email, by: req.dbUser.email });
  res.json({ ok: true, message: `Two-factor reset for ${target.email}. They can enrol again from Profile.` });
}));

app.post('/api/profile/change-password', auth, authRateLimit, wrap(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!(await bcrypt.compare(String(currentPassword || ''), req.dbUser.passwordHash))) {
    throw fail(401, 'Current password is wrong');
  }
  validatePasswordStrength(newPassword);
  const user = await store.updateUser(req.user.id, {
    passwordHash: await bcrypt.hash(newPassword, 10),
    tokenVersion: (Number(req.dbUser.tokenVersion) || 0) + 1,
  });
  // Fresh token for this device; every older token is now invalid.
  res.json({ ok: true, token: sign(user), user: publicUser(user) });
}));

app.post('/api/profile/change-email', auth, wrap(async (req, res) => {
  const newEmail = String(req.body?.newEmail || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(newEmail)) throw fail(400, 'Enter a valid email address');
  if (!(await bcrypt.compare(String(req.body?.password || ''), req.dbUser.passwordHash))) {
    throw fail(401, 'Password is wrong');
  }
  const existing = await store.findUserByEmail(newEmail);
  if (existing && existing.id !== req.user.id) throw fail(409, 'That email is already registered');
  const updated = await store.updateUser(req.user.id, { email: newEmail, emailVerified: false });
  const { user, emailSent } = await issueVerification(updated);
  res.json({ ok: true, user: publicUser(user), verificationRequired: true, emailSent });
}));

app.get('/api/profile/sessions', auth, wrap(async (req, res) => {
  const meta = req.dbUser.staffMeta || {};
  const currentKey = security.deviceKey(req);
  res.json({
    lastLoginAt: meta.lastLoginAt || null, lastDevice: meta.lastDevice || null,
    lastIp: meta.lastIp || null, lastCountry: meta.lastCountry || null,
    sessions: (Array.isArray(meta.sessions) ? meta.sessions : [])
      .map(({ key, ...rest }) => ({ ...rest, current: key === currentKey })),
    notices: Array.isArray(meta.securityNotices) ? meta.securityNotices : [],
  });
}));

app.post('/api/profile/logout-all', auth, wrap(async (req, res) => {
  // Invalidates ALL tokens including the current one — client logs out.
  await store.updateUser(req.user.id, {
    tokenVersion: (Number(req.dbUser.tokenVersion) || 0) + 1,
  });
  res.json({ ok: true, message: 'Signed out on all devices' });
}));

app.delete('/api/profile', auth, wrap(async (req, res) => {
  if (!(await bcrypt.compare(String(req.body?.password || ''), req.dbUser.passwordHash))) {
    throw fail(401, 'Password is wrong');
  }
  await store.deleteUser(req.user.id);
  res.json({ ok: true });
}));

/* ---------- screensaver settings ---------- */
app.get('/api/settings/screensaver', auth, wrap(async (req, res) => {
  const settings = screensaverSettingsOf(req.dbUser);
  res.json({ settings, ...settings });
}));

app.patch('/api/settings/screensaver', auth, wrap(async (req, res) => {
  const settings = validateScreensaverPatch(req.body || {}, screensaverSettingsOf(req.dbUser));
  await store.updateUser(req.user.id, { screensaverSettings: settings });
  const tvs = (await store.listTvsForUser(req.user.id)).filter((t) => t.ownerId === req.user.id);
  for (const tv of tvs) io.to(`tv:${tv.id}`).emit('screensaver:settings', { tvId: tv.id, settings });
  io.to(`user:${req.user.id}`).emit('screensaver:settings', { settings });
  res.json({ settings, ...settings });
}));

app.post('/api/settings/screensaver/test', auth, wrap(async (req, res) => {
  const tvId = req.body?.tvId;
  const tv = tvId && await store.getTv(tvId);
  if (!tv) throw fail(404, 'TV not found');
  if (!(await store.hasRemotePermission(tv.id, req.user.id))) {
    throw fail(403, 'No remote access to this TV');
  }
  const owner = tv.ownerId ? await store.findUserById(tv.ownerId) : null;
  const settings = screensaverSettingsOf(owner || req.dbUser);
  io.to(`tv:${tv.id}`).emit('screensaver:show', { tvId: tv.id, settings });
  res.json({ ok: true });
}));

app.get('/api/auth/me', auth, wrap(async (req, res) => {
  const user = await ensureUploader(await store.findUserById(req.user.id));
  if (!user) throw fail(404, 'User not found');
  res.json({ user: publicUser(user) });
}));

app.patch('/api/auth/theme', auth, wrap(async (req, res) => {
  const { mode, accent } = req.body || {};
  if (!['dark', 'light'].includes(mode)) throw fail(400, 'Theme mode must be dark or light');
  if (!['violet', 'cyan', 'amber', 'emerald', 'rose'].includes(accent)) {
    throw fail(400, 'Theme accent must be violet, cyan, amber, emerald or rose');
  }
  const user = await store.updateUserTheme(req.user.id, { mode, accent });
  if (!user) throw fail(404, 'User not found');
  res.json({ user: publicUser(user) });
}));

/* ---------- channels & shows ---------- */
app.get('/api/channels', auth, wrap(async (req, res) => {
  const channels = await store.listChannelsForUser(req.user.id);
  res.json({ channels: channels.map((c) => decorateChannel(c, null, req.user.id)) });
}));

/* ---------- v7 guide / catch-up / 24-7 programming ---------- */
const publicProgramme = (programme) => ({
  ...programme,
  show: publicShow(programme.show),
});
function guideDayFromQuery(query = {}) {
  const today = startOfDay(new Date());
  let offset = 0;
  if (query.dayOffset !== undefined && query.dayOffset !== '') {
    offset = Number(query.dayOffset);
    if (!Number.isInteger(offset)) throw fail(400, 'dayOffset must be a whole number');
  } else if (query.date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(query.date));
    if (!m) throw fail(400, 'date must be YYYY-MM-DD');
    const picked = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const [ty, tm, td] = tz.dayKey(today).split('-').map(Number);
    offset = Math.round((picked - Date.UTC(ty, tm - 1, td)) / 86400000);
  }
  // Catch-up window: past 7 days, today, and tomorrow.
  if (offset < -CATCHUP_DAYS || offset > 1) {
    throw fail(400, `Guide covers the last ${CATCHUP_DAYS} days, today and tomorrow`);
  }
  return { offset, day: addDays(today, offset), today };
}
/* v11.4.5: derive now/next/upcoming from today's already-generated
 * programmes instead of computeSchedule() regenerating 3 more days per
 * channel. Same shape as guide.scheduleSummary; returns null (caller
 * falls back) when today does not cover 6 upcoming (late night). */
function scheduleFromProgrammes(rawProgrammes, rawShows, now, mode) {
  const byId = new Map(rawShows.map((sh) => [sh.id, sh]));
  const entry = (programme) => (programme ? {
    show: byId.get(programme.showId) || programme.show,
    showId: programme.showId, startsAt: programme.startsAt, endsAt: programme.endsAt,
    programmeId: programme.id, source: programme.source, category: programme.category,
    isNew: programme.isNew, catchUpAvailable: programme.catchUpAvailable,
    catchUpUntil: programme.catchUpUntil,
    ...(programme.seriesFlow ? { seriesFlow: programme.seriesFlow } : {}),
  } : null);
  const current = rawProgrammes.find((programme) => programme.status === 'live') || null;
  const upcoming = rawProgrammes.filter((programme) => new Date(programme.startsAt) > now).slice(0, 6);
  if (rawProgrammes.length && upcoming.length < 6) return null;
  let nowEntry = null;
  if (current) {
    const start = new Date(current.startsAt).getTime();
    const end = new Date(current.endsAt).getTime();
    nowEntry = {
      ...entry(current),
      progress: end > start ? Math.min(1, Math.max(0, (now.getTime() - start) / (end - start))) : 0,
      offsetSec: Math.max(0, Math.floor((now.getTime() - start) / 1000)),
    };
  }
  return { mode, now: nowEntry, next: entry(upcoming[0] || null), upcoming: upcoming.map(entry) };
}
async function guidePayload(userId, query = {}) {
  const { offset, day, today } = guideDayFromQuery(query);
  const now = new Date();
  const channels = await store.listChannelsForUser(userId); // sorted by number
  // v11.4.5: ONE batched shows query for all channels, reused for the
  // guide AND catch-up highlights (was 2 queries x ~60 channels, each a
  // London->North-America round trip, on every guide load/refresh).
  const showsByChannel = await store.listShowsForChannels(channels.map((c) => c.id));
  const withGuide = channels.map((channel) => {
    const rawShows = showsByChannel.get(channel.id) || [];
    const shows = publicShows(rawShows).map(perf.slimShow);
    const rawProgrammes = guideProgrammes(channel, rawShows, day, addDays(day, 1), now);
    const programmes = rawProgrammes
      .map((programme) => perf.slimProgramme(publicProgramme(programme)));
    const mode = channelMode(channel, rawShows);
    const derived = offset === 0
      ? scheduleFromProgrammes(rawProgrammes, rawShows, now, mode) : null;
    return {
      ...perf.slimChannel(decorateChannel(channel, null, userId)),
      shows,
      mode,
      schedule: perf.slimSchedule(derived || computeSchedule(rawShows, now, channel)),
      programmes,
    };
  });
  // Catch-up highlights: most recent available past programmes.
  const highlights = [];
  if (offset === 0) {
    const seen = new Set();
    const past = [];
    for (const channel of channels) {
      const rawShows = showsByChannel.get(channel.id) || [];
      // v11.4.5: highlights are the 12 most recent past programmes;
      // generating 7 days x every channel just to keep 12 was most of
      // the cold guide cost. 2 days always fills the row in practice;
      // full 7-day catch-up still works via ?dayOffset=-7..-1.
      const from = new Date(now.getTime() - 2 * 86400000);
      for (const programme of guideProgrammes(channel, rawShows, from, now, now)) {
        if (programme.catchUpAvailable && programme.status === 'past') {
          past.push({ ...perf.slimProgramme(publicProgramme(programme)), channelName: channel.name, channelNumber: channel.channelNumber ?? null });
        }
      }
    }
    past.sort((a, b) => new Date(b.startsAt) - new Date(a.startsAt));
    for (const item of past) {
      if (seen.has(item.showId)) continue;
      seen.add(item.showId);
      highlights.push(item);
      if (highlights.length >= 12) break;
    }
  }
  const days = [];
  for (let o = -CATCHUP_DAYS; o <= 1; o += 1) {
    const d = addDays(today, o);
    days.push({
      offset: o,
      date: tz.dayKey(d),
      label: o === 0 ? 'Today' : o === 1 ? 'Tomorrow' : o === -1 ? 'Yesterday'
        : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz.TIME_ZONE }),
      catchUp: o < 0,
    });
  }
  return {
    generatedAt: now.toISOString(),
    serverNow: now.toISOString(),
    timeZone: tz.TIME_ZONE,
    dayOffset: offset,
    date: days.find((d) => d.offset === offset)?.date,
    days,
    catchUpDays: CATCHUP_DAYS,
    categories: CATEGORIES,
    catchUpHighlights: highlights,
    channels: withGuide,
  };
}

// EPG: every channel the user can see (owned, shared and subscribed),
// with shows, schedule summary and the selected day's programmes
// (past 7 days = catch-up, today, tomorrow). ?dayOffset=-3 | ?date=YYYY-MM-DD
async function cachedGuidePayload(userId, query) {
  const { offset } = guideDayFromQuery(query); // validates + normalises date
  const key = `epg:${userId}:${offset}`;
  const hit = perfCache.get(key);
  if (hit) return hit;
  return perfCache.set(key, await guidePayload(userId, query), perfTtls.epg);
}
app.get('/api/epg', auth, wrap(async (req, res) => {
  res.json(await cachedGuidePayload(req.user.id, req.query));
}));
app.get('/api/guide', auth, wrap(async (req, res) => {
  res.json(await cachedGuidePayload(req.user.id, req.query));
}));

// Voice assistant intent parsing (clients also parse locally for speed).
app.post('/api/voice/parse', auth, adminV8.guardFlag('voice', 'Voice assistant'), wrap(async (req, res) => {
  const text = String(req.body?.text || '').slice(0, 300);
  res.json({ intent: parseVoiceIntent(text), suggestions: VOICE_SUGGESTIONS });
}));

// Catch-up: validate a programme is inside the 7-day window, then
// either return it for personal playback or send it to a paired TV
// (select + restart from the beginning; live viewers elsewhere are
// untouched because this only changes that TV's playback row).
app.post('/api/catchup/play', auth, adminV8.guardFlag('catchup', 'Catch-up TV'), wrap(async (req, res) => {
  const { channelId, showId, startsAt, tvId } = req.body || {};
  if (!channelId || !showId || !startsAt) {
    throw fail(400, 'channelId, showId and startsAt are required');
  }
  await requireChannelRole(req.user.id, channelId, 'viewer');
  const channel = await store.getChannel(channelId);
  if (!channel) throw fail(404, 'Channel not found');
  const shows = await store.listShows(channelId);
  const start = new Date(startsAt);
  if (Number.isNaN(start.getTime())) throw fail(400, 'startsAt must be an ISO date');
  const now = new Date();
  const from = new Date(start.getTime() - 12 * 3600 * 1000);
  const to = new Date(start.getTime() + 36 * 3600 * 1000);
  const programme = guideProgrammes(channel, shows, from, to, now)
    .find((p) => p.showId === showId
      && Math.abs(new Date(p.startsAt) - start) < 60000);
  if (!programme) throw fail(404, 'That programme is not in the guide');
  if (programme.status === 'upcoming') throw fail(400, 'That programme has not aired yet — set a reminder instead');
  if (!programme.catchUpAvailable) {
    throw fail(410, `Catch-up for this programme ended on ${new Date(programme.catchUpUntil).toLocaleDateString('en-GB')}`, 'catchup_expired');
  }
  const show = shows.find((x) => x.id === showId);
  let playback = null;
  if (tvId) {
    await applyRemoteCommand(req.user.id, tvId, { type: 'selectShow', showId });
    playback = await applyRemoteCommand(req.user.id, tvId, { type: 'restartShow' });
  }
  res.json({
    ok: true,
    channel: decorateChannel(channel, null, req.user.id),
    show: publicShow(show),
    programme: publicProgramme(programme),
    catchUpUntil: programme.catchUpUntil,
    sentToTv: !!tvId,
    playback,
  });
}));

/* 24/7 auto programming settings + preview (Studio). */
async function programmingPreview(channel, settings, date) {
  const shows = await store.listShows(channel.id);
  const day = date ? startOfDay(new Date(date)) : startOfDay(new Date());
  const programmes = generateDayProgrammes(
    { ...channel, programmingSettings: settings }, shows, day, settings,
  ).map((p) => publicProgramme({
    ...p,
    status: new Date(p.endsAt) <= new Date() ? 'past'
      : new Date(p.startsAt) <= new Date() ? 'live' : 'upcoming',
  }));
  return { date: day.toISOString(), programmes, showCount: shows.length,
    seriesFlow: flowSummary(channel, shows, day, settings) };
}
function validatePinsBelong(settings, shows) {
  const ids = new Set(shows.map((s) => s.id));
  const bad = settings.pins.find((pin) => !ids.has(pin.showId));
  if (bad) throw fail(400, 'A pinned show does not belong to this channel');
}
app.get('/api/channels/:id/programming', auth, wrap(async (req, res) => {
  const member = await requireChannelRole(req.user.id, req.params.id, 'viewer');
  const channel = await store.getChannel(req.params.id);
  if (!channel) throw fail(404, 'Channel not found');
  const settings = programmingSettingsOf(channel);
  const shows = await store.listShows(channel.id);
  res.json({
    settings,
    mode: channelMode(channel, shows),
    categories: CATEGORIES,
    canEdit: ['owner', 'editor'].includes(member.role),
    preview: await programmingPreview(channel, settings, req.query.date),
  });
}));
app.post('/api/channels/:id/programming/preview', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const channel = await store.getChannel(req.params.id);
  if (!channel) throw fail(404, 'Channel not found');
  const settings = normalizeProgramming(req.body?.settings || req.body || {}, channel.programmingSettings);
  const shows = await store.listShows(channel.id);
  validatePinsBelong(settings, shows);
  res.json({ settings, preview: await programmingPreview(channel, settings, req.body?.date) });
}));
app.patch('/api/channels/:id/programming', auth, wrap(async (req, res) => {
  const member = await requireChannelRole(req.user.id, req.params.id, 'editor');
  const channel = await store.getChannel(req.params.id);
  if (!channel) throw fail(404, 'Channel not found');
  const settings = normalizeProgramming(req.body?.settings || req.body || {}, channel.programmingSettings);
  const shows = await store.listShows(channel.id);
  validatePinsBelong(settings, shows);
  const category = req.body?.category !== undefined
    ? normalizeCategory(req.body.category) : channel.category || '';
  const updated = await store.updateChannel(channel.id, {
    programmingSettings: settings, category,
  });
  await emitChannelUpdated(updated);
  // TVs already on this channel follow the new programme immediately.
  const playbacks = await store.listAllPlayback().catch(() => []);
  for (const pb of playbacks) {
    if (pb.channelId === channel.id) await emitPlayback(pb.tvId).catch(() => {});
  }
  res.json({
    settings,
    channel: decorateChannel(updated, member, req.user.id),
    preview: await programmingPreview(updated, settings),
  });
}));

// Fetch a playlist's videos (title/duration/thumbnail) via the YouTube
// API. Shared by preview + import. Caller checks YOUTUBE_API_KEY first.
async function fetchPlaylistVideos(playlistId) {
  const key = process.env.YOUTUBE_API_KEY;
  const api = async (pathAndQuery) => {
    let r;
    try { r = await fetch(`https://www.googleapis.com/youtube/v3/${pathAndQuery}&key=${key}`); }
    catch { throw fail(502, 'Could not reach the YouTube API'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(502, data.error?.message || 'YouTube API error');
    return data;
  };
  const items = [];
  let pageToken = '';
  while (items.length < 100) {
    const data = await api(`playlistItems?part=snippet,contentDetails&maxResults=50&playlistId=${encodeURIComponent(playlistId)}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`);
    for (const item of data.items || []) {
      const videoId = item.contentDetails?.videoId || item.snippet?.resourceId?.videoId;
      const thumbs = item.snippet?.thumbnails || {};
      if (videoId) {
        items.push({
          youtube_video_id: videoId,
          source_type: 'youtube', source_url: '',
          title: item.snippet?.title || `YouTube ${videoId}`,
          duration_sec: null,
          thumbnail: thumbs.medium?.url || thumbs.high?.url || thumbs.default?.url
            || `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
        });
      }
      if (items.length >= 100) break;
    }
    pageToken = data.nextPageToken || '';
    if (!pageToken) break;
  }
  if (!items.length) throw fail(400, 'That playlist has no videos we can import (is it public?)');
  // Durations (and fresher titles) in batches of 50.
  const details = new Map();
  for (let i = 0; i < items.length; i += 50) {
    const ids = items.slice(i, i + 50).map((x) => x.youtube_video_id).join(',');
    const data = await api(`videos?part=contentDetails,snippet&id=${encodeURIComponent(ids)}`);
    for (const v of data.items || []) {
      details.set(v.id, { durationSec: parseIsoDuration(v.contentDetails?.duration), title: v.snippet?.title });
    }
  }
  for (const item of items) {
    const d = details.get(item.youtube_video_id) || {};
    item.duration_sec = d.durationSec ?? null;
    if (d.title) item.title = d.title;
  }
  return items;
}

const playlistIdFromBody = (body = {}) => parsePlaylistId(
  body.url || body.playlistUrl || body.playlistId || body.playlist_id || '',
);
const requireYoutubeKey = (what) => {
  if (!process.env.YOUTUBE_API_KEY) {
    throw fail(501, `YOUTUBE_API_KEY is not set in server/.env — ${what} needs a YouTube API key (manual YouTube URL entry still works)`);
  }
};

// Preview a playlist so the user can pick/reorder videos before importing.
app.post('/api/channels/import-playlist/preview', auth, wrap(async (req, res) => {
  await requireUploader(req);
  requireYoutubeKey('playlist preview');
  const playlistId = playlistIdFromBody(req.body);
  if (!playlistId) throw fail(400, 'Paste a YouTube playlist URL (with list=...) or a playlist id starting with PL');
  const videos = await fetchPlaylistVideos(playlistId);
  res.json({ playlistId, videos });
}));

// Import a YouTube playlist as a channel (or into an existing channel).
// With an ordered `videos` array (from preview, selected/reordered) the
// shows are created in exactly that order and no API key is needed.
app.post('/api/channels/import-playlist', auth, wrap(async (req, res) => {
  await requireUploader(req);
  let videos;
  if (Array.isArray(req.body?.videos) && req.body.videos.length) {
    // Selected/reordered preview items; custom-source items
    // (source_type/source_url/poster/media fields) import as-is too.
    videos = req.body.videos.slice(0, 100).map((v) => parseShowCreate(v || {}));
  } else {
    requireYoutubeKey('playlist import');
    const playlistId = playlistIdFromBody(req.body);
    if (!playlistId) throw fail(400, 'Paste a YouTube playlist URL (with list=...) or a playlist id starting with PL');
    videos = await fetchPlaylistVideos(playlistId);
  }

  let channel; let member;
  if (req.body?.channelId) {
    member = await requireChannelRole(req.user.id, req.body.channelId, 'editor');
    channel = await store.getChannel(req.body.channelId);
    if (!channel) throw fail(404, 'Channel not found');
  } else {
    const ownedCount = (await store.listChannelsForUser(req.user.id))
      .filter((c) => c.ownerId === req.user.id).length;
    assertLimit('channels', ownedCount, req);
    channel = await store.createChannel({
      ownerId: req.user.id,
      name: req.body?.name || 'Imported playlist',
      description: 'Imported from a YouTube playlist',
    });
    member = { role: 'owner', source: 'owner' };
  }
  const existing = await store.listShows(channel.id);
  if (adminV8.settings().limits.maxShowsPerChannel
    && existing.length + videos.length > adminV8.settings().limits.maxShowsPerChannel) {
    throw fail(403, v81.limitError('shows',
      adminV8.settings().limits.maxShowsPerChannel,
      adminV8.settings().limits.maxShowsPerChannel), 'limit_reached');
  }
  let sortOrder = existing.reduce((max, s) => Math.max(max, s.sortOrder || 0), -1) + 1;
  const shows = [];
  for (const item of videos) {
    // Fetched playlist items are snake_case YouTube rows; selected
    // items already went through parseShowCreate (camelCase fields).
    const fields = item.sourceType ? item : parseShowCreate({
      ...item,
      poster_url: item.thumbnail || '',
    });
    shows.push(await store.createShow({
      ...fields, channelId: channel.id, sortOrder: sortOrder++,
    }));
  }
  await emitChannelUpdated(channel);
  res.status(201).json({
    channel: decorateChannel(channel, member, req.user.id),
    added: shows.length, shows: publicShows(shows),
  });
}));

app.post('/api/channels', auth, wrap(async (req, res) => {
  await requireUploader(req);
  if (!req.body?.name) throw fail(400, 'Channel name is required');
  const fields = applyLogoOverlayPatch(validateChannelFields(req.body), null);
  if (fields.logoUrl === KEEP_EXISTING_MEDIA) fields.logoUrl = '';
  if (fields.logoOverlay && String(fields.logoOverlay.mediaUrl || '').includes('/api/media/')) {
    fields.logoOverlay = { ...fields.logoOverlay, mediaUrl: '' };
  }
  const ownedCount = (await store.listChannelsForUser(req.user.id))
    .filter((c) => c.ownerId === req.user.id).length;
  assertLimit('channels', ownedCount, req);
  assertPremiumOnlyAllowed(req, fields);
  if (fields.isPublic) requireVerified(req);
  await assertChannelNumberFree(req.user.id, fields.channelNumber, null);
  // Optional auto-sync straight from creation: { autoSync: { input:
  // '@handle' | url | UC id, includeLatest, position, skipShorts, ... } }
  // (also accepts youtubeHandle / youtube_handle at the top level).
  // The @handle is resolved BEFORE creating anything, so a bad handle
  // fails cleanly with no half-made channel/follow left behind.
  const autoSyncBody = (req.body?.autoSync && typeof req.body.autoSync === 'object')
    ? req.body.autoSync
    : (req.body?.youtubeHandle || req.body?.youtube_handle || req.body?.youtubeInput
      ? { input: req.body.youtubeHandle || req.body.youtube_handle || req.body.youtubeInput }
      : null);
  let resolvedYt = null;
  let autoSyncSettings = null;
  if (autoSyncBody && String(autoSyncBody.input || autoSyncBody.handle || '').trim()) {
    requireVerified(req); // same gate as adding a follow later
    autoSyncSettings = normalizeFollowSettings(autoSyncBody);
    resolvedYt = await resolveYoutubeChannel(
      autoSyncBody.input || autoSyncBody.handle,
    );
  }
  const channel = await store.createChannel({
    ownerId: req.user.id, name: req.body.name, description: req.body.description || '',
    channelNumber: fields.channelNumber, logoUrl: fields.logoUrl || '', isPublic: !!fields.isPublic,
    category: fields.category || '',
    programmingSettings: fields.programmingSettings !== undefined
      ? normalizeProgramming(fields.programmingSettings) : null,
    logoOverlay: fields.logoOverlay || null,
    premiumOnly: !!fields.premiumOnly,
  });
  let followResult = null;
  if (resolvedYt) {
    try {
      followResult = await startAutoSyncFollow(req, channel, resolvedYt, autoSyncSettings);
    } catch (e) {
      // Roll back: never leave a channel whose promised sync failed.
      await store.deleteChannel(channel.id).catch(() => {});
      throw e;
    }
  }
  res.status(201).json({
    channel: decorateChannel(channel, { role: 'owner', source: 'owner' }, req.user.id),
    ...(followResult ? {
      follow: publicFollow(followResult.follow),
      added: publicShows(followResult.added),
      addedCount: followResult.added.length,
      syncMinutes: syncIntervalMinutes(),
      ...(followResult.error
        ? { warning: `Auto-sync is on, but the first check failed: ${followResult.error}. It will retry automatically.` }
        : {}),
    } : {}),
  });
}));

app.post('/api/channels/join', auth, wrap(async (req, res) => {
  const channel = await store.findChannelByShareCode(String(req.body?.shareCode || '').trim().toUpperCase());
  if (!channel) throw fail(404, 'Share code not found');
  assertCanAccessPremiumChannel(req, channel);
  const role = ['viewer', 'remote', 'editor'].includes(req.body?.role) ? req.body.role : 'viewer';
  const member = await store.addMember(channel.id, req.user.id, role, 'share');
  await emitChannelUpdated(channel);
  res.json({ channel: decorateChannel(channel, member, req.user.id), member });
}));

app.get('/api/channels/:id', auth, wrap(async (req, res) => {
  const member = await requireChannelRole(req.user.id, req.params.id, 'viewer');
  const channel = await store.getChannel(req.params.id);
  if (!channel) throw fail(404, 'Channel not found');
  res.json({
    channel: decorateChannel(channel, member, req.user.id),
    shows: publicShows(visibleShows(req, channel, await store.listShows(req.params.id))),
    premiumLocked: !canSeeAllPremium(req, channel), premiumPreview: premiumPreviewOf(channel),
    members: await store.listMembers(req.params.id),
  });
}));

app.patch('/api/channels/:id', auth, wrap(async (req, res) => {
  const member = await requireChannelRole(req.user.id, req.params.id, 'editor');
  const existing = await store.getChannel(req.params.id);
  if (!existing) throw fail(404, 'Channel not found');
  const patch = applyLogoOverlayPatch(validateChannelFields(req.body || {}), existing);
  if (patch.logoUrl === KEEP_EXISTING_MEDIA) patch.logoUrl = existing.logoUrl || '';
  if (patch.logoOverlay && String(patch.logoOverlay.mediaUrl || '').includes('/api/media/')) {
    patch.logoOverlay = { ...patch.logoOverlay,
      mediaUrl: v81.logoOverlayOf(existing).mediaUrl || '' };
  }
  if (patch.programmingSettings !== undefined) {
    patch.programmingSettings = normalizeProgramming(
      patch.programmingSettings, existing.programmingSettings,
    );
  }
  if (patch.isPublic && !existing.isPublic) requireVerified(req);
  assertPremiumOnlyAllowed(req, patch);
  if (patch.channelNumber !== undefined) {
    await assertChannelNumberFree(existing.ownerId, patch.channelNumber, existing.id);
  }
  const channel = await store.updateChannel(req.params.id, patch);
  await emitChannelUpdated(channel);
  res.json({ channel: decorateChannel(channel, member, req.user.id) });
}));

/* v11.2 Studio tools: duplicate preview/confirm + collage logo. */
app.get('/api/channels/:id/duplicates', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const shows = await store.listShows(req.params.id);
  res.json({ ...v112.dedupePlan(shows), totalShows: shows.length,
    note: 'Preview only — nothing is deleted until you confirm.' });
}));
app.post('/api/channels/:id/duplicates/remove', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  if (req.body?.confirm !== true) throw fail(400, 'Confirm required — duplicates are never auto-deleted.');
  const shows = await store.listShows(req.params.id);
  const plan = v112.dedupePlan(shows);
  const wanted = Array.isArray(req.body?.showIds) && req.body.showIds.length
    ? plan.removeIds.filter((id) => req.body.showIds.includes(id)) : plan.removeIds;
  let removed = 0;
  for (const id of wanted) { await store.deleteShow(id).catch(() => {}); removed += 1; } // eslint-disable-line no-await-in-loop
  const channel = await store.getChannel(req.params.id);
  if (channel) await emitChannelUpdated(channel);
  res.json({ ok: true, removed, remainingDuplicates: plan.duplicateCount - removed });
}));
app.post('/api/channels/:id/collage-logo', auth, wrap(async (req, res) => {
  const member = await requireChannelRole(req.user.id, req.params.id, 'editor');
  const existing = await store.getChannel(req.params.id);
  if (!existing) throw fail(404, 'Channel not found');
  const urls = (Array.isArray(req.body?.avatarUrls) ? req.body.avatarUrls : [])
    .filter((u) => /^https?:\/\//i.test(String(u || ''))).slice(0, 6);
  const dataUrl = String(req.body?.dataUrl || '');
  const logoUrl = dataUrl.startsWith('data:image/')
    ? validateImageField(dataUrl, 'Collage logo')
    : v112.collageSvg(urls, existing.name);
  const overlay = v81.normalizeLogoOverlay(
    { enabled: true, position: 'top-right', sizePct: 6, opacity: 0.9, mediaUrl: '' },
    v81.logoOverlayOf(existing));
  const channel = await store.updateChannel(req.params.id, { logoUrl, logoOverlay: overlay });
  await emitChannelUpdated(channel);
  res.json({ channel: decorateChannel(channel, member, req.user.id), sources: urls.length });
}));

app.delete('/api/channels/:id', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'owner');
  const members = await store.listMembers(req.params.id).catch(() => []);
  await store.deleteChannel(req.params.id);
  io.to(`channel:${req.params.id}`).emit('channel:updated', { channel: null, deletedId: req.params.id });
  for (const m of members) {
    io.to(`user:${m.userId}`).emit('channel:updated', { channel: null, deletedId: req.params.id });
  }
  res.json({ ok: true });
}));

// Unsubscribe from a channel added via the store (or leave a shared one).
app.delete('/api/channels/:id/subscription', auth, wrap(async (req, res) => {
  const member = await store.getMember(req.params.id, req.user.id);
  if (!member) throw fail(404, 'You are not subscribed to this channel');
  if (member.role === 'owner') throw fail(400, 'Owners cannot unsubscribe — delete the channel instead');
  await store.removeMember(req.params.id, req.user.id);
  io.to(`user:${req.user.id}`).emit('channel:updated', { channel: null, deletedId: req.params.id, unsubscribedId: req.params.id });
  const channel = await store.getChannel(req.params.id);
  if (channel) await emitChannelUpdated(channel);
  res.json({ ok: true });
}));

// Share: owner/editor gets the code; anyone logged in can join with it.
// Unverified accounts cannot share (or regenerate the code).
app.post('/api/channels/:id/share', auth, adminV8.guardFlag('share', 'Channel sharing'), wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  requireVerified(req);
  let channel = await store.getChannel(req.params.id);
  if (!channel) throw fail(404, 'Channel not found');
  if (req.body?.regenerate) {
    channel = await store.updateChannel(channel.id, { shareCode: code(8) });
    await emitChannelUpdated(channel);
  }
  res.json({ shareCode: channel.shareCode, joinPath: `/studio?join=${channel.shareCode}` });
}));

app.get('/api/channels/:id/members', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'viewer');
  res.json({ members: await store.listMembers(req.params.id) });
}));

app.patch('/api/channels/:id/members/:userId', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'owner');
  if (!['editor', 'viewer', 'remote'].includes(req.body?.role)) throw fail(400, 'Role must be editor, viewer or remote');
  res.json({ member: await store.setMemberRole(req.params.id, req.params.userId, req.body.role) });
}));

app.delete('/api/channels/:id/members/:userId', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'owner');
  if (req.params.userId === req.user.id) throw fail(400, 'Owner cannot remove themselves');
  await store.removeMember(req.params.id, req.params.userId);
  res.json({ ok: true });
}));

app.get('/api/channels/:id/shows', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'viewer');
  const channel = await store.getChannel(req.params.id);
  const all = await store.listShows(req.params.id);
  const visible = visibleShows(req, channel, all);
  res.json({ shows: publicShows(visible), premiumLocked: !canSeeAllPremium(req, channel),
    lockedCount: all.length - visible.length, premiumPreview: premiumPreviewOf(channel) });
}));

// Optional insert position (0-based) from position/index; null = end.
function parsePosition(body = {}) {
  const raw = body.position !== undefined ? body.position : body.index;
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw fail(400, 'Position must be a whole number (0 = first)');
  return n;
}
// Add a show: YouTube URL/id (legacy fields or url/source_url), or a
// custom source — direct .mp4/.m4v, .webm, .m3u8 (HLS) URL, or an
// embed/player URL with source_type:'embed'. Optional poster_url
// (URL or <=500KB data URL), media_type show|movie|episode,
// season_number/episode_number, title, duration_sec, position.
app.post('/api/channels/:id/shows', auth, wrap(async (req, res) => {
  await requireUploader(req);
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const fields = parseShowCreate(req.body || {});
  const existing = await store.listShows(req.params.id);
  assertLimit('shows', existing.length, req);
  const duplicate = findDuplicateShow(existing, fields);
  if (duplicate) throwDuplicateShow(duplicate);
  const position = parsePosition(req.body || {});
  let show = await store.createShow({
    ...fields, channelId: req.params.id, sortOrder: existing.length,
  });
  // Insert at position (shifting others) or append at the end; either
  // way sort_order is rewritten 0..n-1 in final order.
  const orderedIds = existing.map((x) => x.id);
  orderedIds.splice(position === null ? orderedIds.length : Math.min(position, orderedIds.length), 0, show.id);
  let shows = await store.reorderShows(req.params.id, orderedIds);
  if (position === null) shows = await autoOrganiseShows(req.params.id);
  show = shows.find((x) => x.id === show.id) || show;
  await emitShowUpdated(req.params.id, { show, shows });
  res.status(201).json({ show: publicShow(show), shows: publicShows(shows) });
}));

// Multi-add from search/playlist picks. Duplicates (already in channel
// or repeated in the batch) are skipped and reported, not an error.
app.post('/api/channels/:id/shows/bulk', auth, wrap(async (req, res) => {
  await requireUploader(req);
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const videos = req.body?.videos;
  if (!Array.isArray(videos) || !videos.length) {
    throw fail(400, 'videos must be a non-empty array of {youtube_video_id|source_url, title, duration_sec, ...}');
  }
  if (videos.length > 100) throw fail(400, 'Add at most 100 videos at a time');
  const position = parsePosition(req.body || {});
  const existing = await store.listShows(req.params.id);
  assertLimit('shows', existing.length, req);
  const maxShows = adminV8.settings().limits.maxShowsPerChannel;
  const seenYoutubeIds = new Set(existing.map((x) => x.youtubeVideoId).filter(Boolean));
  const seenSourceUrls = new Set(existing.map((x) => x.sourceUrl).filter(Boolean));
  const added = []; const skipped = [];
  for (const v of videos) {
    let fields;
    try {
      fields = parseShowCreate(v || {});
    } catch (e) {
      skipped.push({
        youtube_video_id: v?.youtube_video_id || v?.youtubeVideoId || null,
        source_url: v?.source_url || v?.sourceUrl || v?.url || null,
        title: String(v?.title || '').slice(0, 300),
        reason: e.code || 'invalid_source', error: e.message,
      });
      continue;
    }
    if ((fields.youtubeVideoId && seenYoutubeIds.has(fields.youtubeVideoId))
      || (fields.sourceUrl && seenSourceUrls.has(fields.sourceUrl))) {
      skipped.push({
        youtube_video_id: fields.youtubeVideoId || null,
        source_url: fields.sourceUrl || null,
        title: fields.title, reason: 'duplicate', duplicate: true,
      });
      continue;
    }
    if (maxShows && existing.length + added.length >= maxShows) {
      skipped.push({
        youtube_video_id: fields.youtubeVideoId || null,
        source_url: fields.sourceUrl || null,
        title: fields.title, reason: 'limit_reached',
        error: v81.limitError('shows', maxShows, maxShows),
      });
      continue;
    }
    if (fields.youtubeVideoId) seenYoutubeIds.add(fields.youtubeVideoId);
    if (fields.sourceUrl) seenSourceUrls.add(fields.sourceUrl);
    added.push(await store.createShow({
      ...fields, channelId: req.params.id,
      sortOrder: existing.length + added.length,
    }));
  }
  const orderedIds = existing.map((x) => x.id);
  orderedIds.splice(
    position === null ? orderedIds.length : Math.min(position, orderedIds.length),
    0, ...added.map((x) => x.id),
  );
  let shows = added.length ? await store.reorderShows(req.params.id, orderedIds) : existing;
  if (added.length && position === null) shows = await autoOrganiseShows(req.params.id);
  const addedFinal = added.map((x) => shows.find((y) => y.id === x.id) || x);
  if (added.length) await emitShowUpdated(req.params.id, { shows, added: addedFinal });
  res.status(201).json({
    added: publicShows(addedFinal), addedCount: addedFinal.length,
    skipped, skippedCount: skipped.length, shows: publicShows(shows),
  });
}));

// v11.3: auto-organise by Ep/Episode/E01/Part number in titles.
async function autoOrganiseShows(channelId) {
  const all = await store.listShows(channelId);
  // v11.4.7: episode grouping only for series/serial channels —
  // movie/song channels keep their order untouched.
  const channel = await store.getChannel(channelId).catch(() => null);
  if (channel && !isSeriesChannel(channel, all, {})) return all;
  if (!episodeSort.hasEpisodeNumbers(all)) return all;
  const sorted = episodeSort.sortShowsByEpisode(all);
  if (sorted.every((s, i) => s.id === all[i].id)) return all;
  return store.reorderShows(channelId, sorted.map((s) => s.id));
}
app.post('/api/channels/:id/shows/auto-organise', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const shows = await autoOrganiseShows(req.params.id);
  await emitShowUpdated(req.params.id, { shows, reordered: true });
  res.json({ ok: true, shows: publicShows(shows),
    message: 'Shows organised by episode / part number.' });
}));

// Persist a new show order (owner/editor only). Listed shows get
// sort_order 0..n-1 in the given order; any unlisted shows keep their
// relative order after them.
app.patch('/api/channels/:id/shows/reorder', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const showIds = req.body?.showIds || req.body?.show_ids;
  if (!Array.isArray(showIds) || !showIds.length) {
    throw fail(400, 'showIds must be a non-empty array of show ids in the new order');
  }
  if (new Set(showIds).size !== showIds.length) throw fail(400, 'showIds contains duplicates');
  const existing = await store.listShows(req.params.id);
  const byId = new Map(existing.map((s) => [s.id, s]));
  for (const sid of showIds) {
    if (!byId.has(sid)) throw fail(400, 'Every showId must belong to this channel');
  }
  const ordered = [...showIds, ...existing.filter((x) => !showIds.includes(x.id)).map((x) => x.id)];
  const shows = await store.reorderShows(req.params.id, ordered);
  await emitShowUpdated(req.params.id, { shows, reordered: true });
  res.json({ shows: publicShows(shows) });
}));

// Edit a show, including switching its source (YouTube <-> mp4/webm/
// hls/embed), poster_url, media_type and season/episode numbers.
// View-only members (store subscribers) get 403, as with adding.
app.patch('/api/shows/:id', auth, wrap(async (req, res) => {
  const existing = await store.getShow(req.params.id);
  if (!existing) throw fail(404, 'Show not found');
  await requireChannelRole(req.user.id, existing.channelId, 'editor');
  const patch = parseShowPatch(req.body || {}, existing);
  if (patch.sourceType !== undefined || patch.sourceUrl !== undefined
    || patch.youtubeVideoId !== undefined) {
    const merged = { ...existing, ...patch };
    const duplicate = findDuplicateShow(
      await store.listShows(existing.channelId), merged, existing.id);
    if (duplicate) throwDuplicateShow(duplicate);
  }
  const show = await store.updateShow(req.params.id, patch);
  await emitShowUpdated(show.channelId, { show });
  res.json({ show: publicShow(show) });
}));

app.delete('/api/shows/:id', auth, wrap(async (req, res) => {
  const existing = await store.getShow(req.params.id);
  if (!existing) throw fail(404, 'Show not found');
  await requireChannelRole(req.user.id, existing.channelId, 'editor');
  await store.deleteShow(req.params.id);
  await emitShowUpdated(existing.channelId, { show: null, deletedId: req.params.id });
  res.json({ ok: true });
}));


/* ---------- YouTube auto-sync follows ---------- */
// Follow a YouTube channel; new uploads are added as shows automatically.
// Checked every YT_SYNC_MINUTES (default 15, min 5) — so a new upload
// appears within about one interval, not the same second. See ytSync.js.
function publicFollow(f) {
  if (!f) return f;
  const status = !f.enabled ? 'paused' : (f.lastError ? 'error' : 'active');
  return {
    ...f, status,
    youtube_channel_id: f.youtubeChannelId, youtube_title: f.youtubeTitle,
    youtube_thumbnail: f.youtubeThumbnail, channel_id: f.channelId,
    include_latest: f.includeLatest, skip_shorts: f.skipShorts,
    skip_live: f.skipLive, skip_premieres: f.skipPremieres,
    max_shows: f.maxShows, last_checked_at: f.lastCheckedAt,
    last_added_at: f.lastAddedAt, last_added_title: f.lastAddedTitle,
    last_error: f.lastError,
    seenVideoIds: undefined, heldVideos: undefined,
  };
}
async function emitFollowUpdated(follow, extra = {}) {
  const channelId = follow?.channelId || extra.channelId;
  if (!channelId) return;
  const payload = { follow: follow ? publicFollow(follow) : null, channelId, ...extra };
  io.to(`channel:${channelId}`).emit('youtube-follow:updated', payload);
  try {
    const members = await store.listMembers(channelId);
    for (const m of members) io.to(`user:${m.userId}`).emit('youtube-follow:updated', payload);
  } catch { /* ignore */ }
}
const ytSync = createSyncEngine({
  store,
  fetchUploads: (follow) => fetchLatestUploads(follow),
  onAdded: async ({ follow, channel, added, pruned, shows, initial }) => {
    if (added.length) shows = await autoOrganiseShows(channel.id).catch(() => shows);
    await emitShowUpdated(channel.id, { shows, added, autoSync: true });
    await emitFollowUpdated(follow);
    if (!initial && added.length && follow.notifications) {
      const titles = added.map((x) => x.title);
      const message = added.length === 1
        ? `New upload added to ${channel.name}: ${titles[0]}`
        : `${added.length} new uploads added to ${channel.name}: ${titles[0]} +${added.length - 1} more`;
      const payload = {
        channelId: channel.id, channelName: channel.name,
        followId: follow.id, youtubeTitle: follow.youtubeTitle,
        added: publicShows(added), title: 'New upload', message,
      };
      try {
        const members = await store.listMembers(channel.id);
        for (const m of members) {
          const mu = await store.findUserById(m.userId).catch(() => null);
          if (mu && v10.shouldNotify(mu.notificationPrefs, 'newUploads', channel.id)) {
            io.to(`user:${m.userId}`).emit('notification:youtube-sync', payload);
          }
        }
      } catch { /* ignore */ }
      // TV toast on any TV currently playing this channel.
      try {
        const playbacks = await store.listAllPlayback();
        for (const pb of playbacks) {
          if (pb.channelId === channel.id) io.to(`tv:${pb.tvId}`).emit('notification:youtube-sync', payload);
        }
      } catch { /* ignore */ }
      // v6 push: channel owner + members who opted in to new uploads.
      try {
        const members = await store.listMembers(channel.id);
        await sendPushToUsers(members.map((m) => m.userId), {
          title: 'New upload',
          body: message,
          url: `/c/${channel.shareCode}`,
        }, 'newUploads', channel.id);
      } catch { /* ignore */ }
    }
    if (pruned.length) console.log(`[yt-sync] pruned ${pruned.length} old auto-added show(s) from ${channel.name}`);
  },
});
async function getFollowOr404(channelId, followId) {
  const follow = await store.getYoutubeFollow(followId);
  if (!follow || follow.channelId !== channelId) throw fail(404, 'Auto-sync follow not found');
  return follow;
}

/**
 * Create a follow for an already-resolved YouTube channel and run the
 * initial import + baseline. Shared by "add auto-sync to an existing
 * channel" and "create channel with auto-sync". Throws 409 on duplicate.
 */
async function startAutoSyncFollow(req, channel, resolvedYt, settings) {
  const youtubeChannelId = resolvedYt.youtube_channel_id || resolvedYt.channelId;
  const existing = await store.listYoutubeFollowsForChannel(channel.id);
  const myFollows = (await store.listAllYoutubeFollows())
    .filter((f) => f.ownerId === req.user.id).length;
  assertLimit('follows', myFollows, req);
  const duplicate = existing.find((f) => f.youtubeChannelId === youtubeChannelId);
  if (duplicate) {
    const e = fail(409, `“${duplicate.youtubeTitle || resolvedYt.title || 'That YouTube channel'}” is already auto-syncing into this channel`);
    e.follow = publicFollow(duplicate);
    throw e;
  }
  const follow = await store.createYoutubeFollow({
    channelId: channel.id, ownerId: req.user.id, youtubeChannelId,
    youtubeTitle: String(resolvedYt.title || '').slice(0, 200),
    youtubeThumbnail: validateImageField(resolvedYt.thumbnail || '', 'Thumbnail'),
    ...settings,
  });
  const result = await ytSync.syncFollow(follow, { includeLatest: settings.includeLatest });
  await emitFollowUpdated(result.follow);
  return result;
}

app.get('/api/channels/:id/youtube-follows', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const follows = await store.listYoutubeFollowsForChannel(req.params.id);
  res.json({ follows: follows.map(publicFollow), syncMinutes: syncIntervalMinutes() });
}));

app.post('/api/channels/:id/youtube-follows', auth, adminV8.guardFlag('autoSync', 'YouTube auto-sync'), ytResolveRateLimit, wrap(async (req, res) => {
  await requireUploader(req);
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  requireVerified(req); // same gate as sharing/publishing
  const channel = await store.getChannel(req.params.id);
  if (!channel) throw fail(404, 'Channel not found');
  const settings = normalizeFollowSettings(req.body || {});
  // Two ways in: a UC id picked from Studio search (legacy fields), or
  // a directly typed @handle / channel link / UC id in `input`, which
  // the server resolves here so the user never needs the search tabs.
  const directInput = String(
    req.body?.input || req.body?.handle || req.body?.youtube_handle
    || req.body?.youtubeHandle || req.body?.url || '',
  ).trim();
  let resolvedYt;
  if (directInput) {
    resolvedYt = await resolveYoutubeChannel(directInput);
  } else {
    const youtubeChannelId = String(
      req.body?.youtube_channel_id || req.body?.youtubeChannelId || req.body?.channelId || '',
    ).trim();
    if (!/^UC[\w-]{22}$/.test(youtubeChannelId)) {
      throw fail(400, 'Enter a YouTube @handle (e.g. @MrBeast), a channel link, or pick the channel from Studio search');
    }
    resolvedYt = {
      youtube_channel_id: youtubeChannelId,
      title: String(req.body?.youtube_title || req.body?.youtubeTitle || req.body?.title || '').slice(0, 200),
      thumbnail: req.body?.youtube_thumbnail || req.body?.youtubeThumbnail || req.body?.thumbnail || '',
    };
  }
  const result = await startAutoSyncFollow(req, channel, resolvedYt, settings);
  res.status(201).json({
    follow: publicFollow(result.follow),
    added: publicShows(result.added), addedCount: result.added.length,
    syncMinutes: syncIntervalMinutes(),
    ...(result.error ? { warning: `Follow saved, but the first check failed: ${result.error}. It will retry automatically.` } : {}),
  });
}));

app.patch('/api/channels/:id/youtube-follows/:followId', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const follow = await getFollowOr404(req.params.id, req.params.followId);
  const settings = normalizeFollowSettings(req.body || {}, follow);
  const updated = await store.updateYoutubeFollow(follow.id, settings);
  await emitFollowUpdated(updated);
  res.json({ follow: publicFollow(updated) });
}));

app.post('/api/channels/:id/youtube-follows/:followId/sync', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const follow = await getFollowOr404(req.params.id, req.params.followId);
  const result = await ytSync.syncFollow(follow, { manual: true });
  if (result.added?.length) await autoOrganiseShows(req.params.id).catch(() => {});
  await emitFollowUpdated(result.follow);
  res.json({
    follow: publicFollow(result.follow),
    added: publicShows(result.added), addedCount: result.added.length,
    prunedCount: result.pruned.length,
    ...(result.error ? { error: result.error } : {}),
    ...(result.skipped ? { skipped: result.skipped } : {}),
  });
}));

// Removing a follow stops future syncs; shows already added stay.
app.delete('/api/channels/:id/youtube-follows/:followId', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const follow = await getFollowOr404(req.params.id, req.params.followId);
  await store.deleteYoutubeFollow(follow.id);
  await emitFollowUpdated(null, { channelId: req.params.id, deletedId: follow.id });
  res.json({ ok: true });
}));

/* ---------- channel store (public channels) ---------- */
app.get('/api/store', optionalAuth, adminV8.guardFlag('store', 'Channel store'), wrap(async (req, res) => {
  // v11.4.5: cached per user/guest + search text (membership badges
  // differ per user, so never share across users).
  const cacheKey = `store:${req.user?.id || 'guest'}:${String(req.query.q || '')}`;
  const cachedStore = perfCache.get(cacheKey);
  if (cachedStore) return res.json(cachedStore);
  // v11: guests can browse public channels; adding still needs login.
  const [channels, mine] = await Promise.all([
    store.listPublicChannels(req.query.q || ''),
    req.user ? store.listChannelsForUser(req.user.id) : Promise.resolve([]),
  ]);
  const mineById = new Map(mine.map((c) => [c.id, c]));
  const payload = {
    channels: channels.map((c) => {
      const membership = mineById.get(c.id);
      return {
        ...perf.slimChannel(decorateChannel(c, membership || null, req.user?.id || null)),
        showCount: c.showCount, ownerName: c.ownerName,
      };
    }),
  };
  perfCache.set(cacheKey, payload, perfTtls.store);
  return res.json(payload);
}));

// Adding from the store SUBSCRIBES (view-only membership, source='store')
// instead of copying: owner edits show up for subscribers immediately,
// and subscribers can never edit the channel or its shows.
app.post('/api/store/:id/add', auth, adminV8.guardFlag('store', 'Channel store'), wrap(async (req, res) => {
  const channel = await store.getChannel(req.params.id);
  if (!channel || !channel.isPublic) throw fail(404, 'Public channel not found');
  if (channel.ownerId === req.user.id) throw fail(400, 'That channel is already yours');
  assertCanAccessPremiumChannel(req, channel);
  const existing = await store.getMember(channel.id, req.user.id);
  const member = await store.addMember(channel.id, req.user.id, 'viewer', 'store');
  if (!existing) {
    store.createAnalyticsEvent({
      userId: req.user.id, channelId: channel.id, type: 'store_add', seconds: 0,
    }).catch(() => {});
  }
  await emitChannelUpdated(channel);
  io.to(`user:${req.user.id}`).emit('channel:updated', {
    channel: { ...channel, logoUrl: channel.logoUrl || '', logo_url: channel.logoUrl || '' },
  });
  res.status(existing ? 200 : 201).json({
    channel: decorateChannel(channel, member, req.user.id),
    member, subscribed: true, alreadyAdded: !!existing, copiedShows: 0,
    shows: publicShows(visibleShows(req, channel, await store.listShows(channel.id))),
    premiumLocked: !canSeeAllPremium(req, channel), premiumPreview: premiumPreviewOf(channel),
  });
}));

/* ---------- reminders ---------- */
async function enrichReminder(reminder) {
  const [show, channel] = await Promise.all([
    store.getShow(reminder.showId), store.getChannel(reminder.channelId),
  ]);
  const shows = channel ? await store.listShows(channel.id) : [];
  return {
    id: reminder.id, channelId: reminder.channelId, showId: reminder.showId,
    minutesBefore: reminder.minutesBefore, notifiedAt: reminder.notifiedAt || null,
    createdAt: reminder.createdAt,
    showTitle: show?.title || '', channelName: channel?.name || '',
    show: show ? publicShow(show) : null,
    nextStartsAt: shows.length ? nextStartForShow(shows, reminder.showId, new Date(), channel) : null,
  };
}

app.get('/api/reminders', auth, wrap(async (req, res) => {
  const reminders = await store.listReminders(req.user.id);
  res.json({ reminders: await Promise.all(reminders.map(enrichReminder)) });
}));

app.post('/api/reminders', auth, wrap(async (req, res) => {
  const show = req.body?.showId && await store.getShow(req.body.showId);
  if (!show) throw fail(404, 'Show not found');
  const minutesBefore = req.body.minutesBefore === undefined ? 5 : Number(req.body.minutesBefore);
  if (![5, 15, 30].includes(minutesBefore)) throw fail(400, 'Reminder must be 5, 15 or 30 minutes before');
  const reminder = await store.createReminder({
    userId: req.user.id, channelId: show.channelId, showId: show.id, minutesBefore,
  });
  res.status(201).json({ reminder: await enrichReminder(reminder) });
}));

app.delete('/api/reminders/:id', auth, wrap(async (req, res) => {
  const reminder = await store.getReminder(req.params.id);
  if (!reminder || reminder.userId !== req.user.id) throw fail(404, 'Reminder not found');
  await store.deleteReminder(req.params.id);
  res.json({ ok: true });
}));


/* v11.3 inbox: announcements + offers + reminders, past to now. */
app.get('/api/inbox', auth, wrap(async (req, res) => {
  const [reminders, announcements, banners] = await Promise.all([
    store.listReminders(req.user.id),
    store.listAnnouncements(100).catch(() => []),
    store.v8List('banners').catch(() => []),
  ]);
  const enriched = await Promise.all(reminders.map(enrichReminder));
  const items = [
    ...enriched.map((r) => ({
      id: `reminder-${r.id}`, kind: 'reminder', title: r.showTitle || 'Show reminder',
      text: `${r.channelName || ''}${r.nextStartsAt ? ` · starts ${new Date(r.nextStartsAt).toISOString()}` : ''} · ${r.minutesBefore} min before`,
      createdAt: r.createdAt, reminder: r,
    })),
    ...(announcements || []).map((a) => ({
      id: `announcement-${a.id}`, kind: 'announcement', title: a.title, text: a.body || '',
      url: a.url || '/', createdAt: a.createdAt,
    })),
    ...(banners || [])
      .filter((b) => ['offer', 'ad', 'announcement'].includes(b.kind))
      .map((b) => ({
        id: `offer-${b.id}`, kind: b.kind, title: b.title, text: b.text || b.body || '',
        url: b.linkUrl || '', ctaLabel: b.ctaLabel || '', mediaUrl: b.mediaUrl || '',
        mediaType: b.mediaType || 'image', bg: b.bg || '', fg: b.fg || '',
        startsAt: b.startsAt || null, endsAt: b.endsAt || null,
        createdAt: b.createdAt || b.startsAt || null,
      })),
  ].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  res.json({ items, reminders: enriched, announcements, offers: items.filter((i) => i.kind !== 'reminder') });
}));

/* ---------- TVs, pairing, playback ---------- */
// TV browser calls this (login optional) and shows the pairing code on screen.
app.post('/api/tvs', optionalAuth, wrap(async (req, res) => {
  const tv = await store.createTv({ name: req.body?.name || 'TV', ownerId: req.user?.id || null });
  await store.setPlayback(tv.id, {});
  res.status(201).json({ tv });
}));

app.get('/api/tvs', auth, wrap(async (req, res) => res.json({ tvs: await store.listTvsForUser(req.user.id) })));

// Phone claims a TV by the code shown on the TV screen.
app.post('/api/tvs/claim', auth, wrap(async (req, res) => {
  const attemptKey = `pair:${req.ip || 'ip'}:${req.user.id}`;
  if (remoteAccess.limiter.blocked(attemptKey)) {
    throw fail(429, 'Too many pairing attempts — wait 10 minutes and try the fresh code on the TV');
  }
  const tv = await store.findTvByPairingCode(String(req.body?.pairingCode || '').trim().toUpperCase());
  if (!tv) {
    const r = remoteAccess.limiter.fail(attemptKey);
    if (r.suspicious) console.warn('[remote] suspicious pairing attempts from', req.ip);
    throw fail(404, 'Pairing code not found — check the code on the TV');
  }
  remoteAccess.limiter.clear(attemptKey);
  if (!tv.ownerId) await store.updateTv(tv.id, { ownerId: req.user.id });
  else if (tv.ownerId !== req.user.id) await store.addRemotePermission(tv.id, req.user.id); // extra remote user
  // v10.10 security: pairing code rotates after every successful claim,
  // so a photographed/old code cannot be reused.
  await store.updateTv(tv.id, { pairingCode: code(6) });
  await remoteAccess.registerDevice({
    tvId: tv.id, userId: req.user.id, name: req.body?.deviceName,
    userAgent: req.headers['user-agent'],
    sessionExpiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
  }).catch(() => {});
  await remoteAccess.audit({ tvId: tv.id, actorId: req.user.id, action: 'paired a remote phone (code rotated)', kind: 'pairing' });
  const claimed = await store.getTv(tv.id);
  io.to(`tv:${tv.id}`).emit('tv:claimed', { tv: claimed });
  await emitPlayback(tv.id);
  res.json({ tv: claimed });
}));

// Give another registered user remote access to your TV.
app.post('/api/tvs/:id/remote-users', auth, wrap(async (req, res) => {
  const tv = await store.getTv(req.params.id);
  if (!tv || tv.ownerId !== req.user.id) throw fail(403, 'Only the TV owner can add remote users');
  const other = await store.findUserByEmail(String(req.body?.email || '').toLowerCase());
  if (!other) throw fail(404, 'No account with that email — ask them to register first');
  await store.addRemotePermission(tv.id, other.id);
  res.json({ ok: true });
}));

// Owner locks/unlocks the remote (locked = only the owner can control).
app.post('/api/tvs/:id/lock', auth, wrap(async (req, res) => {
  const tv = await store.getTv(req.params.id);
  if (!tv) throw fail(404, 'TV not found');
  if (tv.ownerId !== req.user.id) throw fail(403, 'Only the TV owner can lock the remote');
  const updated = await store.updateTv(tv.id, { remoteLocked: !!req.body?.locked });
  await emitPlayback(tv.id);
  res.json({ tv: updated });
}));

/* ---------- guest remote access ---------- */
const publicGuest = (g) => ({
  id: g.id, guestCode: g.guestCode, name: g.name || '',
  expiresAt: g.expiresAt, revoked: !!g.revoked, createdAt: g.createdAt,
});
async function requireTvOwner(req) {
  const tv = await store.getTv(req.params.id);
  if (!tv) throw fail(404, 'TV not found');
  if (tv.ownerId !== req.user.id) throw fail(403, 'Only the TV owner can manage guest access');
  return tv;
}

app.post('/api/tvs/:id/guest', auth, wrap(async (req, res) => {
  requireVerified(req);
  const tv = await requireTvOwner(req);
  const pin = String(req.body?.pin || '');
  if (!/^\d{4,8}$/.test(pin)) throw fail(400, 'Guest PIN must be 4-8 digits');
  const hours = Math.max(1, Math.min(24 * 30, Number(req.body?.hours) || 6));
  let guestCode = code(6);
  while (await store.getGuestByCode(guestCode)) guestCode = code(6);
  const session = await store.createGuestSession({
    tvId: tv.id, guestCode,
    pinHash: await bcrypt.hash(pin, 10),
    name: String(req.body?.name || '').trim().slice(0, 60),
    expiresAt: new Date(Date.now() + hours * 60 * 60 * 1000),
  });
  // v10.10: optional per-guest permissions stored as a grant.
  let grant = null;
  if (req.body?.permissions || req.body?.preset) {
    const v1010 = require('./v1010');
    grant = await store.v8Create('remote_grants', {
      tvId: tv.id, userId: null, guestId: session.id,
      name: session.name || 'Guest',
      permissions: v1010.normalizePerms(req.body.permissions),
      preset: req.body.preset || 'custom',
      expiresAt: new Date(session.expiresAt).toISOString(), revoked: false,
    }).catch(() => null);
  }
  res.status(201).json({ guest: publicGuest(session), pin, grant, link: `/remote?guest=${session.guestCode}` });
}));

app.get('/api/tvs/:id/guests', auth, wrap(async (req, res) => {
  const tv = await requireTvOwner(req);
  res.json({ guests: (await store.listGuestsForTv(tv.id)).map(publicGuest) });
}));

app.delete('/api/tvs/:id/guests/:guestId', auth, wrap(async (req, res) => {
  const tv = await requireTvOwner(req);
  const session = await store.getGuestById(req.params.guestId);
  if (!session || session.tvId !== tv.id) throw fail(404, 'Guest session not found');
  await store.revokeGuest(session.id);
  res.json({ ok: true });
}));

// Guest claims access with the code + PIN the owner gave them.
app.post('/api/guest/claim', authRateLimit, adminV8.guardFlag('guestMode', 'Guest remote mode'), wrap(async (req, res) => {
  const guestCodeIn = String(req.body?.guestCode || '').trim().toUpperCase();
  const attemptKey = `guest:${req.ip || 'ip'}:${guestCodeIn}`;
  if (remoteAccess.limiter.blocked(attemptKey)) {
    throw fail(429, 'Too many guest attempts — wait 10 minutes or ask the owner for a new link');
  }
  const session = await store.getGuestByCode(guestCodeIn);
  if (!session) {
    remoteAccess.limiter.fail(attemptKey);
    throw fail(404, 'Guest code not found — check the code from the TV owner');
  }
  if (!(await bcrypt.compare(String(req.body?.pin || ''), session.pinHash))) {
    const r = remoteAccess.limiter.fail(attemptKey);
    if (r.suspicious) {
      const tv0 = await store.getTv(session.tvId).catch(() => null);
      if (tv0) await remoteAccess.alertOwner(tv0, '⚠️ Suspicious remote attempt', `Repeated wrong guest PIN for ${tv0.name || 'your TV'}.`);
    }
    throw fail(401, 'Wrong PIN');
  }
  remoteAccess.limiter.clear(attemptKey);
  assertGuestUsable(session);
  const tv = await store.getTv(session.tvId);
  if (!tv) throw fail(404, 'TV not found');
  if (tv.remoteLocked) throw fail(403, 'Remote is locked by the owner');
  const name = String(req.body?.name || session.name || '').trim().slice(0, 60);
  const expiresIn = Math.max(1, Math.floor((new Date(session.expiresAt) - Date.now()) / 1000));
  const token = jwt.sign(
    { type: 'guest', guestId: session.id, tvId: tv.id, name },
    JWT_SECRET, { expiresIn },
  );
  await remoteAccess.registerDevice({
    tvId: tv.id, guestId: session.id, name: name || req.body?.deviceName,
    userAgent: req.headers['user-agent'],
    sessionExpiresAt: new Date(session.expiresAt).toISOString(),
  }).catch(() => {});
  await remoteAccess.audit({ tvId: tv.id, guestId: session.id, actorName: name || 'Guest', action: 'guest remote connected', kind: 'guest' });
  const grant = await remoteAccess.grantFor({ guestId: session.id }).catch(() => null);
  const channels = tv.ownerId
    ? (await store.listChannelsForUser(tv.ownerId)).map((c) => decorateChannel(c, null, tv.ownerId))
    : [];
  res.json({ token, tv, channels, permissions: grant?.permissions || null, expiresAt: session.expiresAt });
}));

app.get('/api/guest/channels', guestAuth, wrap(async (req, res) => {
  const session = await store.getGuestById(req.guest.guestId);
  assertGuestUsable(session, req.guest.tvId);
  const tv = await store.getTv(session.tvId);
  if (!tv) throw fail(404, 'TV not found');
  const channels = tv.ownerId
    ? (await store.listChannelsForUser(tv.ownerId)).map((c) => decorateChannel(c, null, tv.ownerId))
    : [];
  res.json({ tv, channels, now: await nowPlaying(tv.id) });
}));

// TV reads this on load/reconnect to catch up (then Socket.IO keeps it live).
app.get('/api/tvs/:id/now', wrap(async (req, res) => {
  const payload = await nowPlaying(req.params.id);
  if (!payload.tv) throw fail(404, 'TV not found');
  res.json(payload);
}));

app.get('/api/tvs/:id/playback', auth, wrap(async (req, res) => {
  if (!(await store.hasRemotePermission(req.params.id, req.user.id))) throw fail(403, 'No remote access to this TV');
  res.json(await nowPlaying(req.params.id));
}));

app.post('/api/tvs/:id/remote', auth, wrap(async (req, res) => {
  res.json(await applyRemoteCommand(req.user.id, req.params.id, req.body || {}));
}));
// v10.10: guest HTTP command (socket remains primary; same authorization).
app.post('/api/tvs/:id/guest-command', guestAuth, wrap(async (req, res) => {
  if (req.guest.tvId !== req.params.id) throw fail(403, 'Guest session is for a different TV');
  res.json(await applyRemoteCommand(null, req.params.id, req.body || {}, { guest: req.guest }));
}));

/* ---------- YouTube search: videos + channels (server-side key only) ---------- */
// Quota-friendly: maxResults capped at 25 and responses cached in memory
// for 10 minutes per query (search.list costs 100 quota units a call).
const ytCache = new Map();
const YT_CACHE_MS = 10 * 60 * 1000;
async function ytCached(key, loader) {
  const hit = ytCache.get(key);
  if (hit && Date.now() - hit.at < YT_CACHE_MS) return hit.data;
  const data = await loader();
  ytCache.set(key, { at: Date.now(), data });
  if (ytCache.size > 200) ytCache.delete(ytCache.keys().next().value);
  return data;
}
async function ytApi(pathAndQuery) {
  adminV8.noteYtCall(pathAndQuery.startsWith('search?') ? 100 : 1);
  let r;
  try {
    r = await fetch(`https://www.googleapis.com/youtube/v3/${pathAndQuery}&key=${process.env.YOUTUBE_API_KEY}`);
  } catch { throw fail(502, 'Could not reach the YouTube API'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw fail(502, data.error?.message || 'YouTube API error');
  return data;
}
const ytThumb = (snippet, fallbackId) => {
  const t = snippet?.thumbnails || {};
  return t.medium?.url || t.high?.url || t.default?.url
    || (fallbackId ? `https://i.ytimg.com/vi/${fallbackId}/mqdefault.jpg` : null);
};
// Video shape (snake_case per API spec + camelCase aliases):
// {youtube_video_id,title,channel_title,channel_id,thumbnail,duration_sec,...}
const ytVideo = (videoId, snippet = {}, durationSec = null) => ({
  youtube_video_id: videoId, videoId,
  title: snippet.title || `YouTube ${videoId}`,
  channel_title: snippet.channelTitle || snippet.videoOwnerChannelTitle || '',
  channelTitle: snippet.channelTitle || snippet.videoOwnerChannelTitle || '',
  channel_id: snippet.channelId || snippet.videoOwnerChannelId || null,
  channelId: snippet.channelId || snippet.videoOwnerChannelId || null,
  thumbnail: ytThumb(snippet, videoId),
  duration_sec: durationSec, durationSec,
  youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
  description: snippet.description || '', publishedAt: snippet.publishedAt || null,
});
// Channel shape:
// {youtube_channel_id,title,description,thumbnail,subscriber_count,video_count,...}
const ytChannel = (item) => {
  const stats = item.statistics || {};
  const subs = stats.hiddenSubscriberCount ? null
    : (stats.subscriberCount !== undefined ? Number(stats.subscriberCount) : null);
  const vids = stats.videoCount !== undefined ? Number(stats.videoCount) : null;
  return {
    youtube_channel_id: item.id, channelId: item.id,
    title: item.snippet?.title || '',
    description: item.snippet?.description || '',
    thumbnail: ytThumb(item.snippet),
    subscriber_count: subs, subscriberCount: subs,
    video_count: vids, videoCount: vids,
    customUrl: item.snippet?.customUrl || null,
  };
};
async function ytDurations(videoIds) {
  const map = new Map();
  for (let i = 0; i < videoIds.length; i += 50) {
    const ids = videoIds.slice(i, i + 50).join(',');
    if (!ids) continue;
    const data = await ytApi(`videos?part=contentDetails&id=${encodeURIComponent(ids)}`);
    for (const v of data.items || []) map.set(v.id, parseIsoDuration(v.contentDetails?.duration));
  }
  return map;
}
async function ytVideoStats(videoIds) {
  const map = new Map();
  for (let i = 0; i < videoIds.length; i += 50) {
    const ids = videoIds.slice(i, i + 50).join(',');
    if (!ids) continue;
    const data = await ytApi(`videos?part=contentDetails,statistics,snippet&id=${encodeURIComponent(ids)}`);
    for (const v of data.items || []) map.set(v.id, {
      durationSec: parseIsoDuration(v.contentDetails?.duration),
      viewCount: v.statistics?.viewCount !== undefined ? Number(v.statistics.viewCount) : null,
      likeCount: v.statistics?.likeCount !== undefined ? Number(v.statistics.likeCount) : null,
      publishedAt: v.snippet?.publishedAt || null,
    });
  }
  return map;
}
async function ytChannelDetails(channelIds) {
  const map = new Map();
  for (let i = 0; i < channelIds.length; i += 50) {
    const ids = channelIds.slice(i, i + 50).join(',');
    if (!ids) continue;
    const data = await ytApi(`channels?part=snippet,statistics,contentDetails&id=${encodeURIComponent(ids)}`);
    for (const item of data.items || []) map.set(item.id, item);
  }
  return map;
}
const ytMaxResults = (req) => Math.max(1, Math.min(25, Number(req.query.maxResults) || 25));

app.get('/api/youtube/search', auth, wrap(async (req, res) => {
  requireYoutubeKey('YouTube search');
  const q = String(req.query.q || '').trim();
  if (!q) throw fail(400, 'Search query q is required');
  adminV8.recordSearch(req.user.id, q, 'youtube');
  const type = String(req.query.type || 'video').toLowerCase();
  if (!['video', 'channel'].includes(type)) throw fail(400, 'type must be video or channel');
  const pageToken = String(req.query.pageToken || '');
  const maxResults = ytMaxResults(req);
  const data = await ytCached(`search:${type}:${q.toLowerCase()}:${pageToken}:${maxResults}`, async () => {
    const search = await ytApi(
      `search?part=snippet&type=${type}&maxResults=${maxResults}&q=${encodeURIComponent(q)}`
      + (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''),
    );
    let results;
    if (type === 'video') {
      const items = (search.items || []).filter((i) => i.id?.videoId);
      const durations = await ytDurations(items.map((i) => i.id.videoId));
      results = items.map((i) => ytVideo(i.id.videoId, i.snippet, durations.get(i.id.videoId) ?? null));
    } else {
      const ids = (search.items || []).map((i) => i.id?.channelId).filter(Boolean);
      const details = await ytChannelDetails(ids);
      results = ids.map((id) => details.get(id)).filter(Boolean).map(ytChannel);
    }
    return {
      type, results,
      ...(type === 'video' ? { videos: results } : { channels: results }),
      nextPageToken: search.nextPageToken || null,
      prevPageToken: search.prevPageToken || null,
    };
  });
  res.json(data);
}));

// Browse a YouTube channel's uploads (or search within it with q).
app.get('/api/youtube/channel/:channelId/videos', auth, wrap(async (req, res) => {
  requireYoutubeKey('YouTube channel browsing');
  const channelId = String(req.params.channelId || '');
  if (!/^UC[\w-]{22}$/.test(channelId)) throw fail(400, 'channelId must be a YouTube channel id (UC...)');
  const q = String(req.query.q || '').trim();
  const pageToken = String(req.query.pageToken || '');
  const maxResults = ytMaxResults(req);
  const data = await ytCached(
    `channel-videos:${channelId}:${q.toLowerCase()}:${pageToken}:${maxResults}`,
    async () => {
      const details = await ytChannelDetails([channelId]);
      const item = details.get(channelId);
      if (!item) throw fail(404, 'YouTube channel not found');
      const channel = ytChannel(item);
      let videos; let nextPageToken = null; let prevPageToken = null;
      if (q) {
        const search = await ytApi(
          `search?part=snippet&type=video&channelId=${encodeURIComponent(channelId)}`
          + `&maxResults=${maxResults}&q=${encodeURIComponent(q)}`
          + (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''),
        );
        const items = (search.items || []).filter((i) => i.id?.videoId);
        const durations = await ytDurations(items.map((i) => i.id.videoId));
        videos = items.map((i) => ytVideo(i.id.videoId, i.snippet, durations.get(i.id.videoId) ?? null));
        nextPageToken = search.nextPageToken || null;
        prevPageToken = search.prevPageToken || null;
      } else {
        const uploads = item.contentDetails?.relatedPlaylists?.uploads;
        if (!uploads) throw fail(404, 'That channel has no public uploads playlist');
        const page = await ytApi(
          `playlistItems?part=snippet,contentDetails&maxResults=${maxResults}`
          + `&playlistId=${encodeURIComponent(uploads)}`
          + (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''),
        );
        const items = (page.items || [])
          .map((i) => ({ videoId: i.contentDetails?.videoId || i.snippet?.resourceId?.videoId, snippet: i.snippet }))
          .filter((i) => i.videoId);
        const durations = await ytDurations(items.map((i) => i.videoId));
        videos = items.map((i) => ytVideo(i.videoId, i.snippet, durations.get(i.videoId) ?? null));
        nextPageToken = page.nextPageToken || null;
        prevPageToken = page.prevPageToken || null;
      }
      return { channel, videos, results: videos, nextPageToken, prevPageToken };
    },
  );
  res.json(data);
}));

// Resolve a typed @handle / bare handle / channel URL / UC id to a
// channel preview (thumbnail, name, @handle, counts when available).
// Works with YOUTUBE_API_KEY (Data API forHandle) and without it
// (public page/RSS best-effort) — see ytResolve.js.
app.get('/api/youtube/resolve-channel', auth, ytResolveRateLimit, wrap(async (req, res) => {
  const channel = await resolveYoutubeChannel(req.query.input || req.query.handle || '');
  res.json({ channel });
}));


/* ================= v6: push, share pages, admin, analytics ================= */

/* ---------- web push + notification preferences ---------- */
app.get('/api/push/config', (_req, res) => {
  res.json({ configured: pushSender.configured(), publicKey: pushSender.publicKey() });
});

function validatePushSubscription(sub) {
  const endpoint = String(sub?.endpoint || '').trim();
  if (!/^https:\/\//i.test(endpoint) || endpoint.length > 2048) {
    throw fail(400, 'subscription.endpoint must be an https URL');
  }
  const keys = sub?.keys || {};
  if (typeof keys.p256dh !== 'string' || !keys.p256dh
    || typeof keys.auth !== 'string' || !keys.auth) {
    throw fail(400, 'subscription.keys.p256dh and subscription.keys.auth are required');
  }
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

app.post('/api/push/subscribe', auth, adminV8.guardFlag('push', 'Push notifications'), wrap(async (req, res) => {
  const subscription = validatePushSubscription(req.body?.subscription || req.body);
  const saved = await store.upsertPushSubscription(req.user.id, subscription);
  res.status(201).json({ ok: true, configured: pushSender.configured(), subscription: { id: saved.id, endpoint: saved.endpoint } });
}));

app.delete('/api/push/subscribe', auth, wrap(async (req, res) => {
  const endpoint = String(req.body?.endpoint || req.query?.endpoint || '').trim();
  if (!endpoint) throw fail(400, 'endpoint is required');
  const removed = await store.deletePushSubscription(req.user.id, endpoint);
  res.json({ ok: true, removed });
}));

app.get('/api/me/notification-prefs', auth, wrap(async (req, res) => {
  const prefs = normalizeNotificationPrefs(req.dbUser.notificationPrefs);
  res.json({ prefs, ...prefs });
}));

app.put('/api/me/notification-prefs', auth, wrap(async (req, res) => {
  const input = req.body?.prefs || req.body || {};
  for (const key of ['master', 'newUploads', 'reminders', 'announcements', 'offers', 'aiAdds']) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean') {
      throw fail(400, `${key} must be true or false`);
    }
  }
  const prefs = normalizeNotificationPrefs(input, req.dbUser.notificationPrefs);
  await store.updateUser(req.user.id, { notificationPrefs: prefs });
  res.json({ ok: true, prefs, ...prefs });
}));

/* ---------- public share pages (OG meta + preview data) ---------- */
// The share code is the secret: /api/share/:code works for any channel
// (public or private). A channel id only works when the channel is public.
async function resolveShareChannel(codeOrId) {
  const raw = String(codeOrId || '').trim();
  if (!raw) return null;
  const byCode = await store.findChannelByShareCode(raw.toUpperCase());
  if (byCode) return byCode;
  const byId = await store.getChannel(raw).catch(() => null);
  return byId && byId.isPublic ? byId : null;
}

async function sharePayload(channel) {
  const [owner, shows, members] = await Promise.all([
    store.findUserById(channel.ownerId).catch(() => null),
    store.listShows(channel.id),
    store.listMembers(channel.id).catch(() => []),
  ]);
  const schedule = computeSchedule(shows, new Date(), channel);
  const nowShow = schedule.now?.show || null;
  const ownerName = owner?.name || owner?.email?.split('@')[0] || '';
  const subscribers = members.filter((m) => m.role !== 'owner').length;
  return {
    channel: {
      id: channel.id,
      name: channel.name,
      description: channel.description || '',
      channelNumber: channel.channelNumber ?? null,
      logoUrl: channel.logoUrl || '',
      logo_url: channel.logoUrl || '',
      isPublic: !!channel.isPublic,
      featured: !!channel.featured,
    premiumOnly: !!channel.premiumOnly, premium_only: !!channel.premiumOnly,
      shareCode: channel.shareCode,
      ownerName,
      subscriberCount: subscribers,
      memberCount: members.length,
      showCount: shows.length,
    },
    ownerName,
    subscriberCount: subscribers,
    nowPlaying: nowShow ? {
      showId: nowShow.id,
      title: nowShow.title,
      thumbnail: showThumbnail(nowShow),
      startsAt: schedule.now.startsAt,
      endsAt: schedule.now.endsAt,
    } : null,
    next: schedule.next ? {
      showId: schedule.next.show.id,
      title: schedule.next.show.title,
      startsAt: schedule.next.startsAt,
    } : null,
    shows: shows.slice(0, 12).map((show) => ({
      id: show.id,
      title: show.title,
      thumbnail: showThumbnail(show),
      posterUrl: show.posterUrl || '',
      mediaType: show.mediaType || 'show',
      durationSec: show.durationSec ?? null,
    })),
  };
}

const publicApiUrl = (req) => String(
  process.env.PUBLIC_API_URL || `${req.protocol}://${req.get('host')}`,
).replace(/\/+$/, '');

app.get('/api/share/:code/data', adminV8.guardFlag('share', 'Channel sharing'), wrap(async (req, res) => {
  const channel = await resolveShareChannel(req.params.code);
  if (!channel) throw fail(404, 'Channel not found');
  res.json(await sharePayload(channel));
}));

app.get('/api/share/:code/og.svg', wrap(async (req, res) => {
  const channel = await resolveShareChannel(req.params.code);
  if (!channel) throw fail(404, 'Channel not found');
  const data = await sharePayload(channel);
  res.set('Content-Type', 'image/svg+xml; charset=utf-8');
  res.set('Cache-Control', 'public, max-age=300');
  res.send(buildOgSvg({
    channel,
    ownerName: data.ownerName,
    nowPlayingTitle: data.nowPlaying?.title || '',
  }));
}));

app.get('/api/share/:code', adminV8.guardFlag('share', 'Channel sharing'), wrap(async (req, res) => {
  const channel = await resolveShareChannel(req.params.code);
  if (!channel) throw fail(404, 'Channel not found');
  const data = await sharePayload(channel);
  const number = channel.channelNumber != null ? `CH ${channel.channelNumber} · ` : '';
  const description = channel.description
    || (data.nowPlaying
      ? `Now playing: ${data.nowPlaying.title} — watch ${channel.name} on Telnexa`
      : `Watch ${channel.name} on Telnexa, like a real TV channel`);
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.send(buildShareMetaHtml({
    title: `${number}${channel.name} on Telnexa`,
    description,
    imageUrl: `${publicApiUrl(req)}/api/share/${encodeURIComponent(channel.shareCode)}/og.svg`,
    redirectUrl: `${appUrl()}/c/${encodeURIComponent(channel.shareCode)}`,
  }));
}));

/* ---------- analytics ingest + channel stats ---------- */
// v10.2: aggregate in memory, flush in batches — no DB write (and no
// channel/show lookup query) per 30s heartbeat per viewer.
const analyticsBuffer = dbSaver.createAnalyticsBuffer({
  flushMs: dbSaver.saverEnabled() ? 5 * 60000 : 30000,
  flush: async (row) => {
    // One aggregated row per bucket; count>1 heartbeats fold into seconds
    // (watch time) and plays stay countable via type rows per hour.
    await store.createAnalyticsEvent({
      userId: row.userId, channelId: row.channelId, showId: row.showId,
      type: row.type,
      seconds: row.type === 'heartbeat' || row.type === 'watch'
        ? row.seconds : Math.max(row.seconds, 0),
      createdAt: row.createdAt,
      count: row.count,
    });
  },
});
app.post('/api/analytics/events', optionalAuth, analyticsRateLimit, wrap(async (req, res) => {
  const body = req.body || {};
  const type = String(body.type || '');
  if (!EVENT_TYPES.includes(type)) {
    throw fail(400, `type must be one of: ${EVENT_TYPES.join(', ')}`);
  }
  let seconds = 0;
  if (body.seconds !== undefined && body.seconds !== null) {
    seconds = Number(body.seconds);
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 120) {
      throw fail(400, 'seconds must be a number between 0 and 120');
    }
    seconds = Math.round(seconds);
  }
  const channelId = body.channelId || body.channel_id || null;
  const showId = body.showId || body.show_id || null;
  // v10.2 saver: no per-event DB validation queries. IDs are length-capped;
  // unknown IDs simply aggregate into buckets analytics ignores.
  const capId = (v) => (v ? String(v).slice(0, 80) : null);
  analyticsBuffer.add({
    userId: req.user?.id || null,
    channelId: capId(channelId), showId: capId(showId), type, seconds,
  });
  res.status(202).json({ ok: true, queued: true, event: { type } });
}));

app.get('/api/channels/:id/stats', auth, wrap(async (req, res) => {
  await analyticsBuffer.flushNow().catch(() => {});
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const channel = await store.getChannel(req.params.id);
  if (!channel) throw fail(404, 'Channel not found');
  const days = clampDays(req.query.days, 30);
  const since = new Date(Date.now() - days * 86400000);
  const [events, shows, members] = await Promise.all([
    store.listAnalyticsEvents({ since, channelId: channel.id }),
    store.listShows(channel.id),
    store.listMembers(channel.id).catch(() => []),
  ]);
  const subscribers = members.filter((m) => m.role !== 'owner').length;
  res.json({
    channelId: channel.id,
    ...channelStats({ events, shows, subscribers, days }),
  });
}));

/* ---------- admin + employees (v6.1) ---------- */
const adminUser = (u) => publicUser(u);

/** What the signed-in staff member may see/do — UI renders from this. */
app.get('/api/admin/me', auth, requireAdmin, wrap(async (req, res) => {
  const me = staffUser(req);
  res.json({
    user: adminUser(me),
    role: isSuperAdmin(me) ? 'super_admin' : 'employee',
    isSuperAdmin: isSuperAdmin(me),
    permissions: effectivePermissions(me),
    permissionDefs: PERMISSION_DEFS,
    presets: Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [k, {
      label: v.label, hint: v.hint, permissions: v.permissions,
    }])),
    flags: adminV8.flags(),
  });
}));

app.get('/api/admin/overview', auth, requirePermission('overview.view'), wrap(async (_req, res) => {
  const [totals, users, channels] = await Promise.all([
    store.adminCounts(), store.listAllUsers('', 10), store.listAllChannels(),
  ]);
  res.json({
    totals,
    recentUsers: users.slice(0, 10).map((u) => adminUser(u)),
    recentChannels: channels.slice(0, 10).map((c) => decorateChannel(c, null, null)),
  });
}));

app.get('/api/admin/users', auth, requirePermission('users.view'), wrap(async (req, res) => {
  const users = await store.listAllUsers(req.query.q || '');
  const out = [];
  for (const u of users) {
    const mine = await store.listChannelsForUser(u.id).catch(() => []);
    const status = v10.uploaderStatus(u, mine);
    out.push({ ...adminUser(u), uploaderStatus: status, isUploader: status === 'approved' });
  }
  res.json({ users: out });
}));

app.patch('/api/admin/users/:id', auth, requireAdmin, wrap(async (req, res) => {
  const me = staffUser(req);
  const target = await store.findUserById(req.params.id);
  if (!target) throw fail(404, 'User not found');
  const patch = {};
  const body = req.body || {};
  const guardSuperTarget = () => {
    if (isSuperAdmin(target) && !isSuperAdmin(me)) {
      throw fail(403, 'Employees cannot modify a super admin', 'permission_denied');
    }
  };
  const emailVerified = body.emailVerified !== undefined ? body.emailVerified : body.email_verified;
  if (emailVerified !== undefined) {
    if (!hasPermission(me, 'users.verify')) throw fail(403, 'You do not have permission: users.verify', 'permission_denied');
    guardSuperTarget();
    if (typeof emailVerified !== 'boolean') throw fail(400, 'emailVerified must be true or false');
    patch.emailVerified = emailVerified;
  }
  if (body.banned !== undefined) {
    if (!hasPermission(me, 'users.ban')) throw fail(403, 'You do not have permission: users.ban', 'permission_denied');
    guardSuperTarget();
    if (typeof body.banned !== 'boolean') throw fail(400, 'banned must be true or false');
    if (body.banned && target.id === req.user.id) throw fail(400, 'You cannot ban yourself');
    patch.banned = body.banned;
    if (body.banned && !target.banned) {
      patch.tokenVersion = (Number(target.tokenVersion) || 0) + 1;
    }
  }
  if (body.role !== undefined) {
    // Role changes are super-admin only (employees are managed via
    // /api/admin/employees so permissions are always set with them).
    if (!isSuperAdmin(me)) throw fail(403, 'Only a super admin can change roles', 'super_admin_required');
    const role = body.role === 'admin' ? 'super_admin' : body.role;
    if (!['super_admin', 'employee', 'user'].includes(role)) {
      throw fail(400, 'role must be super_admin, employee or user');
    }
    if (role !== 'super_admin' && target.id === req.user.id) {
      throw fail(400, 'You cannot demote yourself');
    }
    if (role !== 'super_admin' && isAdminEmail(target.email)) {
      throw fail(400, 'This account is a super admin via ADMIN_EMAILS — remove it there first');
    }
    patch.role = role;
    if (role === 'user') { patch.staffPermissions = null; patch.staffPreset = null; patch.staffSuspended = false; }
    if (role === 'employee' && target.role !== 'employee') {
      patch.staffPermissions = normalizePermissions(body.permissions || PRESETS.support.permissions);
      patch.staffPreset = body.preset || 'support';
      patch.staffSuspended = false;
    }
  }
  if (!Object.keys(patch).length) throw fail(400, 'Nothing to update');
  if (patch.banned === true) {
    const approval = await adminV8.maybeApproval(req, 'user.ban',
      { userId: target.id, banned: true }, `Ban user ${target.email}`);
    if (approval) return adminV8.approvalResponse(res, approval);
  }
  const user = await store.updateUser(target.id, patch);
  await logAdmin(req, 'user.update', 'user', target.id, patch);
  res.json({ user: adminUser(user) });
}));

app.delete('/api/admin/users/:id', auth, requirePermission('users.delete'), wrap(async (req, res) => {
  if (req.params.id === req.user.id) throw fail(400, 'You cannot delete yourself');
  const target = await store.findUserById(req.params.id);
  if (!target) throw fail(404, 'User not found');
  if (isSuperAdmin(target) && !isSuperAdmin(staffUser(req))) {
    throw fail(403, 'Employees cannot delete a super admin', 'permission_denied');
  }
  if (isSuperAdmin(target)) throw fail(400, 'Demote this super admin before deleting the account');
  const approval = await adminV8.maybeApproval(req, 'user.delete',
    { userId: target.id }, `Delete user ${target.email}`);
  if (approval) return adminV8.approvalResponse(res, approval);
  await logAdmin(req, 'user.delete', 'user', target.id, { email: target.email });
  await store.deleteUser(target.id);
  res.json({ ok: true });
}));

app.get('/api/admin/channels', auth, requirePermission('channels.view'), wrap(async (req, res) => {
  const channels = await store.listAllChannels(req.query.q || '');
  res.json({ channels: channels.map((c) => decorateChannel(c, null, null)) });
}));

app.patch('/api/admin/channels/:id', auth, requirePermission('channels.feature'), wrap(async (req, res) => {
  const target = await store.getChannel(req.params.id);
  if (!target) throw fail(404, 'Channel not found');
  const patch = {};
  const body = req.body || {};
  if (body.featured !== undefined) {
    if (typeof body.featured !== 'boolean') throw fail(400, 'featured must be true or false');
    patch.featured = body.featured;
  }
  const hidden = body.hiddenFromStore !== undefined ? body.hiddenFromStore : body.hidden_from_store;
  if (hidden !== undefined) {
    if (typeof hidden !== 'boolean') throw fail(400, 'hiddenFromStore must be true or false');
    patch.hiddenFromStore = hidden;
  }
  if (!Object.keys(patch).length) throw fail(400, 'Nothing to update');
  const channel = await store.updateChannel(target.id, patch);
  await logAdmin(req, 'channel.update', 'channel', target.id, patch);
  await emitChannelUpdated(channel);
  res.json({ channel: decorateChannel(channel, null, null) });
}));

app.delete('/api/admin/channels/:id', auth, requirePermission('channels.delete'), wrap(async (req, res) => {
  const target = await store.getChannel(req.params.id);
  if (!target) throw fail(404, 'Channel not found');
  const approval = await adminV8.maybeApproval(req, 'channel.delete',
    { channelId: target.id }, `Delete channel ${target.name}`);
  if (approval) return adminV8.approvalResponse(res, approval);
  const members = await store.listMembers(target.id).catch(() => []);
  await logAdmin(req, 'channel.delete', 'channel', target.id, { name: target.name });
  await store.deleteChannel(target.id);
  io.to(`channel:${target.id}`).emit('channel:updated', { channel: null, deletedId: target.id });
  for (const m of members) {
    io.to(`user:${m.userId}`).emit('channel:updated', { channel: null, deletedId: target.id });
  }
  res.json({ ok: true });
}));

app.post('/api/admin/announcements', auth, requirePermission('announcements.send'), wrap(async (req, res) => {
  const title = String(req.body?.title || '').trim().slice(0, 200);
  const body = String(req.body?.body || '').trim().slice(0, 1000);
  const url = String(req.body?.url || '/').trim().slice(0, 500) || '/';
  if (!title) throw fail(400, 'title is required');
  const target = ['all', 'new', 'verified', 'premium'].includes(req.body?.target) ? req.body.target : 'all';
  if (target === 'all') {
    const approval = await adminV8.maybeApproval(req, 'announcement.all',
      { title, body, url, target }, `Announcement to everyone: ${title}`);
    if (approval) return adminV8.approvalResponse(res, approval);
  }
  const { announcement, recipients, breakdown, push } = await adminV8.sendAnnouncement({
    title, body, url, target, createdBy: req.user.id,
  });
  await logAdmin(req, 'announcement.create', 'announcement', announcement.id, { title, target, recipients, breakdown });
  res.status(201).json({ announcement, push, recipients, breakdown });
}));

app.get('/api/admin/audit', auth, requirePermission('audit.view'), wrap(async (req, res) => {
  const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 100));
  const [audit, users] = await Promise.all([
    store.listAdminAudit(limit), store.listAllUsers('', 10000),
  ]);
  const byId = new Map(users.map((u) => [u.id, u]));
  res.json({
    audit: audit.map((a) => ({
      ...a,
      actorEmail: byId.get(a.adminId)?.email || null,
      actorName: byId.get(a.adminId)?.name || null,
    })),
  });
}));

app.get('/api/admin/analytics', auth, requirePermission('analytics.view'), wrap(async (req, res) => {
  await analyticsBuffer.flushNow().catch(() => {});
  const days = clampDays(req.query.days, 30);
  const since = new Date(Date.now() - Math.max(days, 30) * 86400000);
  const [events, users, channels, shows] = await Promise.all([
    store.listAnalyticsEvents({ since }),
    store.listAllUsers(),
    store.listAllChannels(),
    store.listAllShows(),
  ]);
  res.json(aggregateAnalytics({ events, users, channels, shows, days }));
}));

/* ---------- employees (super admin only) ---------- */
const employeeView = (u) => ({
  ...adminUser(u),
  permissions: normalizePermissions(u.staffPermissions),
});
const resolvePermissionsInput = (body) => {
  if (body.permissions !== undefined) return normalizePermissions(body.permissions);
  if (body.preset && PRESETS[body.preset]) return [...PRESETS[body.preset].permissions];
  return [...PRESETS.support.permissions];
};

app.get('/api/admin/employees', auth, requireSuperAdmin, wrap(async (_req, res) => {
  const [users, invites] = await Promise.all([
    store.listAllUsers('', 10000), store.listEmployeeInvites(),
  ]);
  res.json({
    employees: users.filter((u) => isEmployee(u)).map(employeeView),
    superAdmins: users.filter((u) => isSuperAdmin(u) || isAdminEmail(u.email)).map(adminUser),
    invites: invites.filter((i) => i.status === 'pending'),
    permissionDefs: PERMISSION_DEFS,
    presets: Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [k, {
      label: v.label, hint: v.hint, permissions: v.permissions,
    }])),
  });
}));

app.post('/api/admin/employees', auth, requireSuperAdmin, wrap(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail(400, 'A valid email is required');
  if (isAdminEmail(email)) throw fail(400, 'That email is already a super admin (ADMIN_EMAILS)');
  const permissions = resolvePermissionsInput(req.body || {});
  const preset = req.body?.preset && PRESETS[req.body.preset] ? req.body.preset : null;
  const existing = await store.findUserByEmail(email);
  if (existing) {
    if (isSuperAdmin(existing)) throw fail(400, 'That account is a super admin');
    const user = await store.updateUser(existing.id, {
      role: 'employee', staffPermissions: permissions,
      staffPreset: preset, staffSuspended: false,
    });
    await store.deleteEmployeeInviteByEmail(email).catch(() => {});
    await logAdmin(req, 'employee.create', 'user', existing.id, { email, preset, permissions });
    return res.status(201).json({ employee: employeeView(user), invited: false });
  }
  const invite = await store.upsertEmployeeInvite({
    email, permissions, preset, invitedBy: req.user.id,
  });
  await logAdmin(req, 'employee.invite', 'employee_invite', invite.id, { email, preset, permissions });
  const emailSent = await sendLinkEmail(
    email, 'You have been invited to the Telnexa team',
    `${appUrl()}/login`,
    'You have been added as a Telnexa employee. Register with this email address and your staff access will be switched on automatically.',
  ).catch(() => false);
  return res.status(201).json({ invite, invited: true, emailSent });
}));

app.patch('/api/admin/employees/:id', auth, requireSuperAdmin, wrap(async (req, res) => {
  const target = await store.findUserById(req.params.id);
  if (!target || !isEmployee(target)) throw fail(404, 'Employee not found');
  const body = req.body || {};
  const patch = {};
  if (body.permissions !== undefined || body.preset !== undefined) {
    patch.staffPermissions = resolvePermissionsInput(body);
    patch.staffPreset = body.preset && PRESETS[body.preset] ? body.preset : null;
    // With a custom role assigned, direct toggle edits become
    // per-employee overrides on top of the role.
    const meta = { ...(target.staffMeta || {}) };
    if (meta.roleId && body.permissions !== undefined) {
      const role = await store.v8Get('staff_roles', meta.roleId).catch(() => null);
      if (role) {
        const base = normalizePermissions(role.permissions);
        meta.overrides = {
          add: patch.staffPermissions.filter((k) => !base.includes(k)),
          remove: base.filter((k) => !patch.staffPermissions.includes(k)),
        };
        patch.staffMeta = meta;
      }
    }
  }
  if (body.suspended !== undefined) {
    if (typeof body.suspended !== 'boolean') throw fail(400, 'suspended must be true or false');
    patch.staffSuspended = body.suspended;
  }
  if (!Object.keys(patch).length) throw fail(400, 'Nothing to update');
  const user = await store.updateUser(target.id, patch);
  await logAdmin(req, 'employee.update', 'user', target.id, {
    email: target.email, ...patch,
  });
  res.json({ employee: employeeView(user) });
}));

app.delete('/api/admin/employees/:id', auth, requireSuperAdmin, wrap(async (req, res) => {
  // :id may be an employee user id or a pending invite id.
  const target = await store.findUserById(req.params.id);
  if (target && isEmployee(target)) {
    const user = await store.updateUser(target.id, {
      role: 'user', staffPermissions: null, staffPreset: null, staffSuspended: false,
      staffMeta: { ...(target.staffMeta || {}), roleId: null, overrides: null },
    });
    await logAdmin(req, 'employee.remove', 'user', target.id, { email: target.email });
    return res.json({ ok: true, user: adminUser(user) });
  }
  const removed = await store.deleteEmployeeInvite(req.params.id);
  if (!removed) throw fail(404, 'Employee or invite not found');
  await logAdmin(req, 'employee.invite.remove', 'employee_invite', req.params.id, {});
  return res.json({ ok: true });
}));

/* ---------- CSV export (data.export) ---------- */
const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
app.get('/api/admin/export/:kind', auth, requirePermission('data.export'), wrap(async (req, res) => {
  const kind = req.params.kind;
  if (!isSuperAdmin(staffUser(req))) {
    const approvedId = req.query.approvalId;
    let approved = null;
    if (approvedId) {
      const row = await store.v8Get('approvals', approvedId).catch(() => null);
      if (row && row.status === 'approved' && row.action === 'data.export'
        && row.requestedBy === req.user.id && row.payload?.kind === kind && !row.usedAt) approved = row;
    }
    if (!approved) {
      const approval = await adminV8.maybeApproval(req, 'data.export',
        { kind }, `Export ${kind} data (CSV)`);
      if (approval) return adminV8.approvalResponse(res, approval);
    } else {
      await store.v8Update('approvals', approved.id, { usedAt: new Date().toISOString() });
    }
  }
  let rows;
  if (kind === 'users') {
    const users = await store.listAllUsers('', 10000);
    rows = [['id', 'email', 'name', 'role', 'verified', 'banned', 'joined'],
      ...users.map((u) => [u.id, u.email, u.name, u.role, !!u.emailVerified, !!u.banned, u.createdAt])];
  } else if (kind === 'channels') {
    const channels = await store.listAllChannels();
    rows = [['id', 'number', 'name', 'owner_email', 'public', 'featured', 'shows', 'members', 'created'],
      ...channels.map((c) => [c.id, c.channelNumber, c.name, c.ownerEmail, !!c.isPublic,
        !!c.featured, c.showCount, c.memberCount, c.createdAt])];
  } else if (kind === 'analytics') {
    const days = clampDays(req.query.days, 30);
    const since = new Date(Date.now() - Math.max(days, 30) * 86400000);
    const [events, users, channels, shows] = await Promise.all([
      store.listAnalyticsEvents({ since }), store.listAllUsers(),
      store.listAllChannels(), store.listAllShows(),
    ]);
    const agg = aggregateAnalytics({ events, users, channels, shows, days });
    rows = [['day', 'plays', 'watch_seconds', 'new_users'],
      ...(agg.playsPerDay || []).map((r, i) => [r.day, r.plays, r.watchSeconds,
        agg.newUsersPerDay?.[i]?.count ?? ''])];
  } else {
    throw fail(404, 'Export kind must be users, channels or analytics');
  }
  await logAdmin(req, 'data.export', 'export', kind, {});
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="telnexa-${kind}.csv"`);
  res.send(rows.map((r) => r.map(csvCell).join(',')).join('\n'));
}));

/* ---------- Android App Links ---------- */
// Lets the Android app claim https links to this backend. Configure
// ANDROID_PACKAGE_NAME + ANDROID_SHA256_FINGERPRINT (colon-separated hex
// from your signing key); unset returns an empty list.
app.get('/.well-known/assetlinks.json', (_req, res) => {
  const packageName = String(process.env.ANDROID_PACKAGE_NAME || '').trim();
  const fingerprint = String(process.env.ANDROID_SHA256_FINGERPRINT || '').trim();
  if (!packageName || !fingerprint) return res.json([]);
  return res.json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: packageName,
      sha256_cert_fingerprints: [fingerprint],
    },
  }]);
});

app.use((err, _req, res, _next) => {
  if (!err.status || err.status >= 500) adminV8.noteError(err);
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'That image is too large — logos, avatars and posters must be 500KB or smaller' });
  }
  return res.status(err.status || 500).json({
    error: err.message || 'Server error', ...(err.code ? { code: err.code } : {}),
  });
});

/* ---------- Socket.IO realtime ---------- */
io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token;
  if (token) {
    try {
      const p = jwt.verify(token, JWT_SECRET);
      if (p.type === 'guest') socket.guest = { guestId: p.guestId, tvId: p.tvId, name: p.name || '' };
      else {
        // Same token_version check as HTTP auth, so logout-all /
        // password change also drops live sockets to anonymous (TV-local).
        const user = await store.findUserById(p.sub);
        if (user && !user.banned
          && (Number(p.ver) || 0) === (Number(user.tokenVersion) || 0)) socket.userId = p.sub;
      }
    } catch { /* TV may be anonymous */ }
  }
  next();
});

io.on('connection', (socket) => {
  adminV8.presenceSocket(socket);
  remoteAccess.socketHandlers(socket);
  if (socket.userId) socket.join(`user:${socket.userId}`); // reminder notifications
  // TV screen + every phone remote for that TV join the same room,
  // so 3 phones logged in at once all control (and see) the same TV.
  socket.on('tv:join', async (tvId) => {
    if (!tvId) return;
    socket.join(`tv:${tvId}`);
    socket.emit('playback:change', await nowPlaying(tvId));
  });
  socket.on('channel:join', (channelId) => channelId && socket.join(`channel:${channelId}`));
  // TV reports the quality it is actually playing at (allowed TV-local,
  // i.e. anonymous). Stored on playback and broadcast so the phone remote
  // can show requested vs actual.
  socket.on('tv:quality', async ({ tvId, quality } = {}, ack) => {
    try {
      if (!tvId || !(await store.getTv(tvId))) throw fail(404, 'TV not found');
      const actualQuality = normalizeQuality(quality);
      if (!actualQuality) throw fail(400, 'Quality must be auto, 360, 480, 720 or 1080');
      const current = await store.getPlayback(tvId);
      await store.setPlayback(tvId, {
        actualQuality, seekTo: null, restartAt: null,
        lastActorName: current?.lastActorName || null,
        lastAction: current?.lastAction || null,
        updatedBy: current?.updatedBy || null,
      });
      const payload = await emitPlayback(tvId);
      ack?.({ ok: true, payload });
    } catch (e) { ack?.({ ok: false, error: e.message }); }
  });
  socket.on('remote:command', async ({ tvId, command } = {}, ack) => {
    try {
      if (socket.guest) {
        // Guest remote: session re-checked inside applyRemoteCommand.
        const payload = await applyRemoteCommand(null, tvId, command || {}, { guest: socket.guest });
        return ack?.({ ok: true, payload });
      }
      // The TV screen itself (often not logged in) may ONLY change volume,
      // change channel, go to the previous channel, advance to the next
      // show when a video ends, or report its actual quality. Everything
      // else — play/pause, mute, picking a channel/show, setQuality,
      // restartShow, guide — needs a logged-in phone.
      const TV_LOCAL_COMMANDS = ['volumeUp', 'volumeDown', 'channelUp', 'channelDown', 'previousChannel', 'nextShow', 'reportQuality'];
      if (!socket.userId) {
        if (!TV_LOCAL_COMMANDS.includes(command?.type)) throw fail(401, 'Use your phone remote for that');
        const payload = await applyRemoteCommand(null, tvId, command, { tvLocal: true });
        return ack?.({ ok: true, payload });
      }
      const payload = await applyRemoteCommand(socket.userId, tvId, command || {});
      ack?.({ ok: true, payload });
    } catch (e) { ack?.({ ok: false, error: e.message }); }
  });
});

/* ---------- background tick: scheduled shows + reminders ---------- */
let ticking = false;
async function backgroundTick() {
  if (ticking || dbDegraded()) return;
  // v10.2 saver: with nobody connected there is nothing to switch on a
  // screen, so only a 15-minute window touches the DB (reminders, scheduled
  // announcements, alerts, clock auto-close). This is what lets Neon scale
  // to zero instead of burning compute 24/7. DB_SAVER=0 restores 20s ticks.
  const clients = io.engine?.clientsCount || 0;
  const idleWindowDue = Date.now() - lastIdleJobWindowAt >= 15 * 60000;
  if (dbSaver.saverEnabled() && clients === 0 && !idleWindowDue) return;
  if (clients === 0) lastIdleJobWindowAt = Date.now();
  ticking = true;
  try {
    // 1) Scheduled channels: when the programme changes, follow it.
    const [tvs, playbacks] = await Promise.all([store.listAllTvs(), store.listAllPlayback()]);
    const playbackByTv = new Map(playbacks.map((p) => [p.tvId, p]));
    // v11.4.5: one batched shows query for every playing TV's channel.
    const tickShows = await store.listShowsForChannels(
      playbacks.filter((p) => p.playing && p.channelId).map((p) => p.channelId),
    ).catch(() => new Map());
    for (const tv of tvs) {
      const playback = playbackByTv.get(tv.id);
      if (!playback?.playing || !playback.channelId) continue;
      try {
        const channel = await store.getChannel(playback.channelId);
        const shows = tickShows.get(playback.channelId) || [];
        const schedule = computeSchedule(shows, new Date(), channel);
        // v8.0.2: every mode follows the programme clock — rotation
        // included — so playback never diverges from the guide.
        const nowShow = schedule.now?.show;
        // restartShow override: while the scheduled "now" programme is
        // still the one that was on when the user restarted, leave the
        // restarted show alone. Once a programme starting after the
        // restart becomes "now" (next boundary), clear and follow it.
        if (playback.restartOverrideShowId && playback.restartOverrideAt && schedule.now) {
          const boundaryPassed = new Date(schedule.now.startsAt) > new Date(playback.restartOverrideAt);
          if (!boundaryPassed) continue;
          await store.setPlayback(tv.id, { restartOverrideShowId: null, restartOverrideAt: null });
          playback.restartOverrideShowId = null; playback.restartOverrideAt = null;
        }
        if (nowShow && nowShow.id !== playback.showId) {
          await store.setPlayback(tv.id, {
            showId: nowShow.id, playing: true, updatedBy: null, seekTo: null, restartAt: null,
            lastActorName: 'Schedule',
            lastAction: 'Next programme started',
          });
          await emitPlayback(tv.id);
        }
      } catch (e) { console.error('schedule tick (tv)', e.message); }
    }

    // 2) Reminders: notify the user's sockets shortly before a show starts.
    const reminders = await store.listAllReminders();
    const showsByChannel = await store.listShowsForChannels(
      reminders.map((r) => r.channelId)).catch(() => new Map());
    for (const reminder of reminders) {
      try {
        const shows = showsByChannel.get(reminder.channelId) || [];
        const reminderChannel = await store.getChannel(reminder.channelId).catch(() => null);
        let result = reminderDue(reminder, shows, new Date(), reminderChannel);
        if (result.shouldReset) { // notified yesterday; arm it again for today
          await store.updateReminder(reminder.id, { notifiedAt: null });
          result = reminderDue({ ...reminder, notifiedAt: null }, shows, new Date(), reminderChannel);
        }
        if (result.due) {
          const show = shows.find((s) => s.id === reminder.showId);
          const channel = await store.getChannel(reminder.channelId);
          const reminderUser = await store.findUserById(reminder.userId).catch(() => null);
          const notifyOk = reminderUser
            && v10.shouldNotify(reminderUser.notificationPrefs, 'reminders', reminder.channelId);
          if (notifyOk) io.to(`user:${reminder.userId}`).emit('notification:reminder', {
            reminderId: reminder.id, showId: reminder.showId, channelId: reminder.channelId,
            title: show?.title || 'Show starting soon',
            message: `${show?.title || 'Your show'} starts soon${channel ? ` on ${channel.name}` : ''}`,
            startsAt: result.startsAt,
          });
          await sendPushToUsers([reminder.userId], {
            title: show?.title || 'Show starting soon',
            body: `${show?.title || 'Your show'} starts soon${channel ? ` on ${channel.name}` : ''}`,
            url: channel ? `/c/${channel.shareCode}` : '/',
          }, 'reminders', reminder.channelId);
          await store.updateReminder(reminder.id, { notifiedAt: new Date() });
        }
      } catch (e) { console.error('reminder tick', e.message); }
    }
    // 3) v8: scheduled announcements + alert evaluation.
    // v10.2 saver: these scan tables, so run them on a 5-minute cadence
    // (in-memory due check), not on every tick.
    if (!dbSaver.saverEnabled() || Date.now() - (backgroundTick.lastAdminJobsAt || 0) >= 5 * 60000) {
      backgroundTick.lastAdminJobsAt = Date.now();
      await adminV8.jobs();
      await adminV9.jobs(); // auto-close forgotten clock-outs
      // AI daily briefing piggybacks on this 5-min admin tick (DB saver).
      await aiTeam.maybeDaily('jobs').catch(() => null);
      await aiTeam.runQueued().catch(() => 0);
      // v11.4.1 R2 free-tier daily check piggybacks this existing tick
      // (once per UTC day inside; quota-saver, no extra DB wakeups).
      await r2Usage.dailyCheck().catch(() => null);
    }
    // 4) v10.10 scheduled remote scenes (London wall clock, once/minute;
    // rides the existing tick — no extra DB polling job).
    backgroundTick.lastSceneKey = await remoteAccess.runDueScenes(
      tz.zonedParts(new Date()), backgroundTick.lastSceneKey);
  } catch (e) {
    console.error('background tick', e.message);
  } finally {
    ticking = false;
  }
}

/* ---------- v10: Telnexa AI + uploader routes (aiV10.js) ---------- */
async function searchYoutube(query, maxResults = 25) {
  if (!process.env.YOUTUBE_API_KEY) {
    throw fail(501, 'YOUTUBE_API_KEY is not set on the server', 'youtube_key_missing');
  }
  const data = await ytApi(
    `search?part=snippet&type=video&maxResults=${Math.min(25, maxResults)}&q=${encodeURIComponent(query)}`,
  );
  const items = (data.items || []).filter((i) => i.id?.videoId);
  const stats = await ytVideoStats(items.map((i) => i.id.videoId));
  const chanIds = [...new Set(items.map((i) => i.snippet?.channelId).filter(Boolean))];
  const chans = chanIds.length ? await ytChannelDetails(chanIds).catch(() => new Map()) : new Map();
  return items.map((i) => {
    const st = stats.get(i.id.videoId) || {};
    const ch = chans.get(i.snippet?.channelId);
    return { ...ytVideo(i.id.videoId, i.snippet, st.durationSec ?? null),
      viewCount: st.viewCount ?? null, likeCount: st.likeCount ?? null,
      publishedAt: st.publishedAt || i.snippet?.publishedAt || null,
      subscriberCount: ch?.statistics?.hiddenSubscriberCount ? null
        : (ch?.statistics?.subscriberCount !== undefined ? Number(ch.statistics.subscriberCount) : null) };
  });
}
const aiV10 = createAiV10({
  app, store, io, auth, wrap, fail, adminV8, publicUser, staffUser,
  isSuperAdmin, isStaff, requireUploader, ensureUploader, searchYoutube,
  decorateChannel, emitShowUpdated, emitChannelUpdated, sendPushToUsers,
  requireChannelRole, assertLimit, logAdmin, requirePermission, publicShow,
  assertPremiumOnlyAllowed,
});
/* ---------- v10.1: AI round two (aiV101.js) ---------- */
const aiV101 = createAiV101({
  app, store, io, auth, wrap, fail, adminV8, staffUser,
  isSuperAdmin, isStaff, requireUploader, decorateChannel,
  emitShowUpdated, emitChannelUpdated, requireChannelRole,
  assertLimit, logAdmin, publicShow, fetchPlaylistVideos,
  resolveYoutubeChannel, sendPushToUsers,
});

const v109routes = createV109({ app, store, io, auth, optionalAuth, wrap, fail, adminV8, requirePermission, logAdmin, sendPushToUsers, appUrl, requireChannelRole, staffUser, hasPermission });
createVideoUpload({ app, store, auth, wrap, fail, requireChannelRole }); // v11.4.9 device upload
createVersions({ app, wrap, fail, optionalAuth, staffUser, adminV8, currentVersion: VERSION });
createFinance({ app, store, auth, wrap, fail, staffUser, logAdmin });
createPackages({ app, store, auth, wrap, fail, staffUser, logAdmin });
remoteAccess.setRunner(applyRemoteCommand, emitPlayback);
remoteAccess.registerRoutes({ app, auth, optionalAuth, wrap, requireVerified });
/* ---------- demo seed (in-memory mode only) ---------- */
const hhmm = (offsetMinutes) => {
  // Broadcast-timezone wall time, matching how scheduleTime is read.
  const p = tz.zonedParts(new Date(Date.now() + offsetMinutes * 60 * 1000));
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};
async function seedDemo() {
  if (store.mode !== 'memory' || await store.findUserByEmail('demo@example.com')) return;
  const user = await store.createUser({
    email: 'demo@example.com', name: 'Demo', role: 'super_admin', emailVerified: true,
    passwordHash: await bcrypt.hash('demo1234', 10),
    theme: { mode: 'dark', accent: 'violet' },
  });
  // Schedule times are relative to "now" so the guide always shows a
  // programme on now, one next, and more coming up.
  const demoChannels = [
    {
      name: 'Demo Channel', description: 'Edit or delete me in Studio',
      channelNumber: 101, isPublic: true, sampleMovie: true, category: 'General',
      logoUrl: 'https://picsum.photos/seed/setupbox101/200/200',
      shows: [
        ['Demo video — replace with your own YouTube link', 'aqz-KE-bpKQ', -10],
        ['YouTube Developers demo', 'M7lc1UVf-VE', 20],
        ['Nature documentary clip', 'LXb3EKWsInQ', 50],
      ],
    },
    {
      name: 'Music', description: '24/7 auto-programmed demo channel',
      channelNumber: 102, isPublic: false, category: 'Music', autoProgramming: true,
      logoUrl: 'https://picsum.photos/seed/setupbox102/200/200',
      shows: [
        ['Lo-fi beats to relax to', 'jfKfPfyJRdk', -5],
        ['Classic music video', 'dQw4w9WgXcQ', 25],
        ['Demo video encore', 'aqz-KE-bpKQ', 55],
        ['Morning melodies', 'M7lc1UVf-VE', 85],
        ['Evening classics', 'LXb3EKWsInQ', 115],
        ['Night chill mix', 'jfKfPfyJRdk', 145],
      ],
    },
    {
      name: 'Kids', description: 'Demo kids channel',
      channelNumber: 103, isPublic: false, category: 'Kids',
      logoUrl: 'https://picsum.photos/seed/setupbox103/200/200',
      shows: [
        ['Cartoon time', 'aqz-KE-bpKQ', -15],
        ['Sing-along songs', 'M7lc1UVf-VE', 15],
        ['Nature for kids', 'LXb3EKWsInQ', 45],
      ],
    },
  ];
  for (const spec of demoChannels) {
    const channel = await store.createChannel({
      ownerId: user.id, name: spec.name, description: spec.description,
      channelNumber: spec.channelNumber, logoUrl: spec.logoUrl, isPublic: spec.isPublic,
      category: spec.category || '',
      programmingSettings: spec.autoProgramming
        ? normalizeProgramming({ enabled: true, shuffle: true, noRepeatHours: 2 })
        : null,
      // v8.1 demo: logo bug on the first channel so the overlay is visible.
      logoOverlay: spec.channelNumber === 101
        ? v81.normalizeLogoOverlay({ enabled: true, position: 'top-right', sizePct: 10, opacity: 0.92, pill: true })
        : null,
    });
    for (const [i, [title, videoId, offset]] of spec.shows.entries()) {
      await store.createShow({
        channelId: channel.id, title, youtubeVideoId: videoId,
        youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
        // Auto-programmed channels need no manual times.
        scheduleTime: spec.autoProgramming ? null : hhmm(offset),
        durationSec: 1800, sortOrder: i,
        category: spec.category || '',
        description: `${title} on ${spec.name}.`,
      });
    }
    if (spec.sampleMovie) {
      // Sample custom source: a public CC0 test MP4 (MDN interactive
      // examples), labelled as a sample — replace with your own file.
      await store.createShow({
        channelId: channel.id,
        title: 'Sample movie (public test MP4) — replace with your own',
        youtubeVideoId: '', youtubeUrl: '',
        sourceType: 'mp4',
        sourceUrl: 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
        posterUrl: 'https://picsum.photos/seed/setupboxmovie/640/360',
        mediaType: 'movie', seasonNumber: null, episodeNumber: null,
        scheduleTime: hhmm(80), durationSec: 1800, sortOrder: spec.shows.length,
        category: 'Movies', description: 'Sample custom-source movie.',
        subtitleLang: 'en',
        subtitleUrl: `data:text/vtt;base64,${Buffer.from([
          'WEBVTT', '',
          '00:00:01.000 --> 00:00:05.000', 'Welcome to Telnexa subtitles.', '',
          '00:00:06.000 --> 00:00:10.000', 'Pick Hindi or Gujarati and I will translate.', '',
          '00:00:11.000 --> 00:00:16.000', 'This works for custom videos with a subtitle file.', '',
        ].join('\n')).toString('base64')}`,
      });
    }
  }
  // v8 demo staff: an employee with a custom role, a task, chat + banner
  // so the advanced admin can be explored in demo mode.
  try {
    const role = await store.v8Create('staff_roles', {
      name: 'Content Lead', description: 'Demo custom role',
      permissions: ['overview.view', 'live.view', 'channels.view', 'channels.feature',
        'tasks.view', 'tasks.assign', 'chat.use', 'problems.report', 'dashboard.customize'],
      approvalRequired: ['channel.delete', 'bulk.delete', 'flags.change'],
      createdBy: user.id,
    });
    const employee = await store.createUser({
      email: 'employee@example.com', name: 'Demo Employee', role: 'employee',
      emailVerified: true, passwordHash: await bcrypt.hash('demo1234', 10),
      staffPermissions: role.permissions, staffPreset: null,
      staffMeta: { roleId: role.id, shiftStart: '09:00', shiftEnd: '17:00' },
    });
    await store.v8Create('staff_tasks', {
      title: 'Review featured channels', description: 'Check the Store featured row looks good.',
      priority: 'normal', deadline: new Date(Date.now() + 86400000).toISOString(),
      status: 'todo', assigneeId: employee.id, assignerId: user.id, comments: [], completedAt: null,
    });
    const general = await store.v8Create('staff_chat_channels', {
      slug: 'general', name: 'general', description: 'All staff', createdBy: user.id,
    });
    await store.v8Create('staff_messages', {
      channelId: general.id, dmUserId: null, senderId: user.id,
      senderName: 'Demo', text: 'Welcome to the staff chat!', pinned: true,
    });
    await store.v8Create('banners', {
      title: 'Welcome to Telnexa', text: 'Your channels, live like real TV.',
      imageUrl: '', linkUrl: '/guide', bg: '#0e7490', fg: '#ffffff',
      kind: 'banner', audience: 'all', startsAt: null, endsAt: null, enabled: true,
      createdBy: user.id,
    });
    console.log('Demo employee (in-memory mode): employee@example.com / demo1234');
    // ---- v9 demo seed: premium, promo, offers, HR, face clock ----
    const in30 = new Date(Date.now() + 30 * 86400000).toISOString();
    await store.updateUser(user.id, {
      staffMeta: {
        ...(user.staffMeta || {}),
        premium: { plan: 'premium', until: in30, source: 'demo' },
        employeeProfile: {
          department: 'Management', jobTitle: 'Owner', employeeCode: 'SB-001',
          joiningDate: '2026-12-21', hourlyRate: 25, currency: 'GBP',
          emergencyContact: { name: 'Demo Contact', phone: '07000000000', relation: 'Family' },
        },
      },
    });
    await store.updateUser(employee.id, {
      staffMeta: {
        roleId: role.id, shiftStart: '09:00', shiftEnd: '17:00',
        // Demo face enrolment (descriptor only) + one-time bypass, and
        // already clocked in today so the gate lets the demo employee in.
        face: {
          descriptor: v9.DEMO_FACE_DESCRIPTOR, samples: 3, demo: true,
          enrolledAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        },
        clockBypass: {
          grantedBy: user.id, grantedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 12 * 3600000).toISOString(),
          reason: 'Demo bypass',
        },
        employeeProfile: {
          department: 'Content', jobTitle: 'Content Lead', employeeCode: 'SB-002',
          managerId: user.id, joiningDate: '2026-12-22', hourlyRate: 15, currency: 'GBP',
          emergencyContact: { name: 'Demo Contact', phone: '07000000001', relation: 'Family' },
        },
        leaveBalances: { annual: 25, sick: 10, personal: 5, unpaid: 0 },
      },
    });
    await store.v8Create('attendance_records', {
      userId: employee.id, clockInAt: new Date(Date.now() - 2 * 3600000).toISOString(),
      clockOutAt: null, breaks: [], status: 'present', faceVerifiedIn: true,
    });
    // A stale forgotten clock-out from yesterday (auto-closes on read).
    await store.v8Create('attendance_records', {
      userId: user.id,
      clockInAt: new Date(Date.now() - 30 * 3600000).toISOString(),
      clockOutAt: null, breaks: [], status: 'present',
    });
    await store.v8Create('promo_codes', {
      code: 'WELCOME30', kind: 'premium_days', value: 30, campaign: 'Launch',
      maxUses: 100, expiresAt: null, enabled: true, createdBy: user.id,
    });
    await store.v8Create('promo_codes', {
      code: 'SAVE20', kind: 'percent_off', value: 20, campaign: 'Launch',
      maxUses: 0, expiresAt: null, enabled: true, createdBy: user.id,
    });
    await store.v8Create('banners', {
      title: 'Premium launch offer', text: 'Use code WELCOME30 in Profile for 30 days of Premium free.',
      imageUrl: '', mediaUrl: '', mediaType: 'image', linkUrl: '/profile',
      ctaLabel: 'Redeem code', bg: '#7c3aed', fg: '#ffffff', kind: 'offer',
      audience: 'free', startsAt: null, endsAt: null, enabled: true, createdBy: user.id,
    });
    await store.v8Create('banners', {
      title: 'Merry Christmas from Telnexa', text: 'Your Christmas channel plays all day — family can control it from their phones.',
      imageUrl: '', mediaUrl: '', mediaType: 'image', linkUrl: '/guide',
      ctaLabel: 'Open guide', bg: '#0e7490', fg: '#ffffff', kind: 'announcement',
      audience: 'all', startsAt: null, endsAt: null, enabled: true, createdBy: user.id,
    });
    const todayKey = tz.dayKey(new Date());
    await store.v8Create('holidays', { date: '2026-12-25', name: 'Christmas Day', createdBy: user.id });
    await store.v8Create('holidays', { date: '2026-12-26', name: 'Boxing Day', createdBy: user.id });
    await store.v8Create('leave_requests', {
      userId: employee.id, type: 'annual',
      startDate: tz.dayKey(new Date(Date.now() + 7 * 86400000)),
      endDate: tz.dayKey(new Date(Date.now() + 8 * 86400000)),
      days: 2, reason: 'Family trip', status: 'pending', decidedBy: null, decisionNote: '',
    });
    for (let i = 0; i < 5; i += 1) {
      await store.v8Create('shift_rota', {
        userId: employee.id, date: tz.dayKey(new Date(Date.now() + i * 86400000)),
        start: '09:00', end: '17:00', role: 'Content', notes: '', createdBy: user.id,
      });
    }
    await store.v8Create('kb_articles', {
      title: 'How to clock in with face scan', category: 'Attendance',
      body: 'Open Admin. If you are not clocked in, the clock screen appears. First time: register your face (3 samples). After that, look at the camera and tap Clock in. The same face scan is needed to clock out. Only your face descriptor is stored, never a photo. Camera problems? Ask admin for a one-time bypass.',
      createdBy: user.id,
    });
    await store.v8Create('kb_articles', {
      title: 'Handling a forgotten clock-out', category: 'Attendance',
      body: 'If you forget to clock out, the shift auto-closes at your shift end (or midnight) and is flagged needs-review. Clock in fresh next day as normal. Admin can correct the record in Admin → Attendance control.',
      createdBy: user.id,
    });
    const template = await store.v8Create('onboarding_templates', {
      name: 'New employee', steps: v9.normalizeOnboardingSteps(), createdBy: user.id,
    });
    await store.v8Create('onboarding_records', {
      userId: employee.id, templateId: template.id, templateName: template.name,
      steps: template.steps.map((step, i) => ({
        ...step, done: i < 2, document: null, note: '',
        doneAt: i < 2 ? new Date().toISOString() : null,
      })),
      signedOffBy: null, signedOffAt: null,
    });
    await store.v8Create('meetings', {
      title: 'Weekly team meeting',
      startsAt: new Date(Date.now() + 86400000).toISOString(), endsAt: null,
      agenda: 'Channels, premium launch, rota for next week.',
      minutes: '', location: 'Office / video call',
      attendeeIds: [employee.id], organizerId: user.id,
      actionItems: [{ title: 'Check featured channels', assigneeId: employee.id, deadline: null, taskId: null }],
    });
    const folder = await store.v8Create('staff_folders', {
      name: 'General staff files', description: 'Shared documents for all staff',
      allowedPermissions: [], uploadPermissions: [], createdBy: user.id,
    });
    await store.v8Create('staff_files', {
      folderId: folder.id, name: 'Staff handbook (link)',
      description: 'Demo link file', url: 'https://example.com/handbook.pdf',
      kind: 'document', bytes: null, uploadedBy: user.id,
    });
    console.log('Demo v9: promo WELCOME30 / SAVE20, employee clocked in with demo face + bypass.');
    // v10.1 demo: employee availability for AI scheduler + watch
    // analytics so best-time poster has something to learn from.
    const empNow = await store.findUserById(employee.id);
    await store.updateUser(employee.id, {
      staffMeta: {
        ...(empNow.staffMeta || {}),
        availability: {
          mon: { available: true, start: '09:00', end: '17:00' },
          tue: { available: true, start: '09:00', end: '17:00' },
          wed: { available: true, start: '09:00', end: '17:00' },
          thu: { available: true, start: '09:00', end: '17:00' },
          fri: { available: true, start: '09:00', end: '17:00' },
          sat: { available: true, start: '10:00', end: '16:00' },
          sun: { available: false, start: '09:00', end: '17:00' },
        },
      },
    });
    const demoChans = await store.listChannelsForUser(user.id).catch(() => []);
    for (const ch of demoChans) {
      const chShows = await store.listShows(ch.id).catch(() => []);
      for (let i = 0; i < 30; i += 1) {
        const when = new Date(Date.now() - (i % 14) * 86400000);
        when.setHours(ch.category === 'Kids' ? 16 : 19, i % 50, 0, 0);
        // eslint-disable-next-line no-await-in-loop
        await store.createAnalyticsEvent({
          userId: user.id, channelId: ch.id,
          showId: chShows[i % Math.max(1, chShows.length)]?.id || null,
          type: 'play', seconds: 0, createdAt: when,
        }).catch(() => null);
      }
    }
  } catch (e) { console.error('[v8/v9 seed]', e.message); }
  try {
    if (!(await store.findUserByEmail('viewer@example.com'))) {
      await store.createUser({
        email: 'viewer@example.com', name: 'Demo Viewer', role: 'user', emailVerified: true,
        passwordHash: await bcrypt.hash('demo1234', 10),
        theme: { mode: 'dark', accent: 'cyan' },
      });
      console.log('Demo viewer (non-uploader): viewer@example.com / demo1234');
    }
  } catch (e) { console.error('[v10 seed]', e.message); }
  console.log('Demo login (in-memory mode): demo@example.com / demo1234');
}


/* ---------- v10.2 boot: listen first, DB second, never crash-loop ----------
 * Before v10.2 the server only listened after store.init() succeeded, so a
 * Neon quota suspension ("exceeded the quota") exited the process and
 * Render restarted it forever — even /api/ping never answered. Now the HTTP
 * server starts immediately, DB init runs in the background with backoff,
 * and the app serves ping/health + friendly 503s until the DB returns,
 * then recovers fully with no restart. */
let dbReady = false;
let dbInitAttempt = 0;
async function initDatabase() {
  dbInitAttempt += 1;
  try {
    await store.init();
    if (!dbSaver.saverEnabled()) {
      // Persisted cold-start marker (skipped in saver mode: a DB read+write
      // on every boot for a vanity stat is exactly what saver mode avoids).
      try {
        const row = await store.v8Get('global_settings', 'wake');
        const boots = (row?.boots || 0) + 1;
        wakeStats.coldStarts = boots;
        if (row) await store.v8Update('global_settings', 'wake', { boots, lastBootAt: wakeStats.bootAt });
        else await store.v8Create('global_settings', { id: 'wake', boots, lastBootAt: wakeStats.bootAt });
      } catch { /* wake stats are best-effort */ }
    }
    await adminV8.loadFlags();
    await r2Usage.load().catch(() => null); // v11.4.1 guard state before uploads
    await seedDemo();
    // v11.4.2: ADFREE3 launch code (3 days ad-free, NO Premium).
    // Idempotent: created once, never overwrites admin edits/disabling.
    try {
      const promos = await store.v8List('promo_codes');
      if (!promos.some((x) => x.code === 'ADFREE3')) {
        await store.v8Create('promo_codes', { code: 'ADFREE3', kind: 'ad_free_days', value: 3,
          campaign: 'Ad-free launch', maxUses: 0, expiresAt: null, enabled: true, createdBy: 'system:v11.4.2' });
      }
    } catch (e) { console.error('[adfree3 seed]', e.message); }
    // v11.4.3: ADFREE3 homepage offer + announcement copy, seeded once.
    // Admin can edit/disable in Admin -> Homepage offers; seed never
    // overwrites edits (matched by ADFREE3 in title/text).
    try {
      const banners = await store.v8List('banners');
      if (!banners.some((b) => /ADFREE3/i.test(`${b.title || ''} ${b.text || ''}`))) {
        await store.v8Create('banners', {
          title: '🚫 3 days ad-free — code ADFREE3',
          text: 'Use code ADFREE3 in Profile for 3 days with no ads — free, no Premium needed!',
          imageUrl: '', mediaUrl: '', mediaType: 'image', linkUrl: '/profile',
          ctaLabel: 'Redeem ADFREE3', bg: '#0f766e', fg: '#ffffff', kind: 'offer',
          audience: 'all', startsAt: null, endsAt: null, enabled: true,
          createdBy: 'system:v11.4.3',
          announcementTitle: 'New channels coming daily on Telnexa!',
          announcementText: 'Good news! New Hindi, Gujarati and English channels are being added every day. '
            + 'Use code ADFREE3 in Profile for 3 days with no ads — free, no Premium needed!',
        });
      }
    } catch (e) { console.error('[adfree3 offer seed]', e.message); }
    // v11.4.3: starter knowledge-base articles (staff visible), once each.
    try {
      const kb = await store.v8List('kb_articles');
      const starters = [
        { title: 'Daily channel adding — GTPL plan', category: 'Channels', pinned: true,
          summary: 'How daily GTPL batches are added and reported.',
          tags: ['gtpl', 'channels', 'daily'],
          body: 'Each day: open Admin Tasks for today\'s GTPL batch, check the Store first to avoid duplicates, '
            + 'add only missing Hindi/Gujarati/English channels (exclude Local/Miscellaneous), public, official '
            + 'YouTube only, UK-embeddable, logo, small top-right overlay, 24/7, episodes in sequence. '
            + 'No official UK source = mark blocked, never pirated. Upload the detailed daily report to '
            + 'Staff Files in a new folder with public/all-staff view and alert Dhruvin when done.' },
        { title: 'Live Score — manual update (free)', category: 'Live Score', pinned: true,
          summary: 'Update any match score realtime from Admin, no API needed.',
          tags: ['live-score', 'cricket', 'football'],
          body: 'Admin -> Live Score: pick sport, teams, competition, score and clock/overs, then Update score live. '
            + 'Viewers see it instantly. Manual update is always free. Optional licensed API: set '
            + 'CRICKET_API_URL + CRICKET_API_KEY on Lightsail (new deployment); it polls every 2 minutes '
            + 'by default. No pirated streams or scores.' },
        { title: 'ADFREE3 promo and homepage offer', category: 'Offers',
          summary: '3 days ad-free, no Premium — where to edit it.',
          tags: ['adfree3', 'promo', 'offer'],
          body: 'Users redeem ADFREE3 in Profile for 3 days with no ads. It does not give Premium, premium '
            + 'channels or background play. Edit/disable the code in Admin -> Promo codes and the homepage '
            + 'offer in Admin -> Homepage offers. Announcement copy is stored on the offer.' },
      ];
      for (const a of starters) {
        if (!kb.some((x) => x.title === a.title)) {
          await store.v8Create('kb_articles', { ...a, visibility: 'staff', createdBy: 'system:v11.4.3' });
        }
      }
    } catch (e) { console.error('[kb seed]', e.message); }
    await promoteAdminEmails();
    const wasDegraded = !dbReady && dbInitAttempt > 1;
    dbReady = true;
    console.log(`Database ready (data: ${store.mode})${wasDegraded ? ' — recovered from degraded mode, no restart needed' : ''}`);
    io.emit('db:recovered', { at: new Date().toISOString() });
  } catch (e) {
    dbReady = false;
    const kind = dbSaver.classifyDbError(e);
    // Backoff probe: 30s -> 1m -> 2m -> 5m -> 10m cap. A quota-suspended
    // Neon rejects fast; probing rarely costs nothing and recovers alone.
    const delay = Math.min(10 * 60000, 30000 * (2 ** Math.min(dbInitAttempt - 1, 5)));
    console.error(`[db] init failed (${kind || 'error'}): ${e.message} — degraded mode, retrying in ${Math.round(delay / 1000)}s. Server stays up; /api/ping and /api/health answer.`);
    setTimeout(() => { initDatabase().catch(() => {}); }, delay).unref();
  }
}

server.listen(PORT, () => {
  console.log(`Telnexa server v${VERSION} on http://localhost:${PORT}  (data: ${store.mode}, dbSaver: ${dbSaver.saverEnabled() ? 'on' : 'off'})`);
  if (store.mode === 'memory') console.log('No DATABASE_URL set — demo/in-memory mode, data resets on restart.');
  initDatabase().catch(() => {});

  /* Consolidated background jobs (in-memory due checks only). Saver mode
   * batches into fewer, longer windows so Neon can scale to zero:
   *  - schedule/reminder tick: 30s check, DB only when clients connected
   *    or in the 15-min idle window (see backgroundTick);
   *  - YouTube auto-sync: hourly by default in saver (YT_SYNC_MINUTES wins);
   *  - AI auto-fill top-ups: 6-hourly check (rules are daily/weekly);
   *  - duplicate/broken link checks: daily sweep (per-channel 7-day rule);
   *  - analytics flush: aggregated buckets every 5 min.
   * DB_SAVER=0 restores the old aggressive cadences. */
  const saver = dbSaver.saverEnabled();
  jobScheduler.register('schedule-tick', saver ? 30000 : 20000,
    () => backgroundTick(), { critical: true, initialDelayMs: 5000 });
  jobScheduler.register('youtube-sync', syncIntervalMinutes() * 60000,
    async () => { if (adminV8.flagOn('autoSync')) await ytSync.syncAll(); },
    { initialDelayMs: saver ? 5 * 60000 : 20000 });
  jobScheduler.register('ai-autofill', saver ? 6 * 3600000 : 3600000,
    () => aiV10.runDueAutofills(), { initialDelayMs: saver ? 10 * 60000 : 45000 });
  jobScheduler.register('ai-link-check', saver ? 24 * 3600000 : 6 * 3600000,
    () => aiV101.runWeeklyLinkChecks(), { initialDelayMs: saver ? 15 * 60000 : 90000 });
  jobScheduler.register('analytics-flush', saver ? 5 * 60000 : 30000,
    () => analyticsBuffer.flushNow(), { initialDelayMs: saver ? 5 * 60000 : 30000 });
  jobScheduler.register('retention-cleanup', 7 * 24 * 3600000,
    async () => {
      const r = await store.cleanupOld({});
      console.log('[db-saver] weekly retention cleanup', r);
    }, { initialDelayMs: 30 * 60000 });
  jobScheduler.start();
  analyticsBuffer.start();
  console.log(`YouTube auto-sync checks every ${syncIntervalMinutes()} min (saver ${saver ? 'on' : 'off'}).`);
});

/* v11.4.6 graceful shutdown: load balancer / Lightsail deployment
 * sends SIGTERM — stop taking new connections, close sockets, drain. */
let shuttingDown = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    if (shuttingDown) return; shuttingDown = true;
    console.log(`[shutdown] ${signal} — draining connections`);
    io.close(() => {});
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10000).unref();
  });
}

// Last-resort guards: a stray async DB error must never take the server down.
process.on('unhandledRejection', (e) => {
  console.error('[unhandledRejection]', e?.message || e);
});

