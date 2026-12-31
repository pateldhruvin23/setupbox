'use strict';
/* v11.4.0 backend security: headers/CSP, rate limiting, PIN lockout,
 * password policy, SSRF guard for user-supplied URL fetches, and an
 * in-memory security-event log for the Admin → Security section.
 * No new dependencies. In-memory state is per-process: Telnexa runs as
 * ONE Lightsail container (scale 1), so this is the whole fleet; a
 * restart clears counters/lockouts (documented limit). */
const dns = require('dns').promises;
const net = require('net');
const crypto = require('crypto');

/* ---------------- security headers + CSP ---------------- */
// CSP must not break the player: YouTube iframe + API, ytimg/yt3 thumbs,
// Google Fonts, socket.io (wss) and the API on its own origin. Images and
// direct media links can be any https host the channel owner chose
// (logos/posters/MP4/HLS links they have rights to), so img/media allow
// https: — the strict parts are script/object/base/frame-ancestors.
// 'unsafe-inline' script is required by the inline boot skeleton in
// client/index.html; style inline is used across the UI.
const CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://www.youtube.com https://s.ytimg.com https://accounts.google.com https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "frame-src https://www.youtube.com https://www.youtube-nocookie.com https://accounts.google.com https://challenges.cloudflare.com",
  "connect-src 'self' https: wss:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
];
const buildCsp = () => CSP_DIRECTIVES.join('; ');
const PERMISSIONS_POLICY = [
  'camera=(self)', 'microphone=(self)', 'geolocation=()', 'payment=(self)',
  'autoplay=(self "https://www.youtube.com" "https://www.youtube-nocookie.com")',
  'encrypted-media=(self "https://www.youtube.com" "https://www.youtube-nocookie.com")',
  'picture-in-picture=(self "https://www.youtube.com" "https://www.youtube-nocookie.com")',
  'fullscreen=(self "https://www.youtube.com" "https://www.youtube-nocookie.com")',
].join(', ');
const HSTS_VALUE = 'max-age=31536000; includeSubDomains';

function securityHeaders() {
  return (req, res, next) => {
    res.set({
      'Content-Security-Policy': buildCsp(),
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': PERMISSIONS_POLICY,
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
      // API media refs are loaded as <img> from the Vercel origin.
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Permitted-Cross-Domain-Policies': 'none',
    });
    res.removeHeader('X-Powered-By');
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    if (req.secure || proto === 'https' || process.env.FORCE_HSTS === '1') {
      res.set('Strict-Transport-Security', HSTS_VALUE);
    }
    next();
  };
}
const headersStatus = () => ({
  contentSecurityPolicy: true, cspAllowsYoutube: buildCsp().includes('frame-src https://www.youtube.com'),
  hsts: HSTS_VALUE, frameAncestors: "'none'", xFrameOptions: 'DENY',
  noSniff: true, referrerPolicy: 'strict-origin-when-cross-origin',
  permissionsPolicy: 'camera=(self), microphone=(self), geolocation=()',
  xPoweredBy: 'hidden',
});

/* ---------------- security events (Admin → Security) ---------------- */
const events = [];
const MAX_EVENTS = 300;
function recordEvent(type, detail = {}) {
  events.unshift({ type, at: new Date().toISOString(), ...detail });
  if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
}
const maskIp = (ip) => {
  const s = String(ip || '').replace(/^::ffff:/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(s)) return s.replace(/\.\d+$/, '.x');
  if (s.includes(':')) return `${s.split(':').slice(0, 3).join(':')}::x`;
  return s ? 'hidden' : null;
};
const clientIp = (req) => String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');

/* ---------------- rate limiting ---------------- */
const limiterStats = new Map(); // name -> {hits, blocked, windowMs, max}
function createRateLimiter({ name = 'api', windowMs = 60 * 1000, max = 600, accountKey = null, ipMax = null, skipSuccessful = false } = {}) {
  const buckets = new Map();
  const stat = { hits: 0, blocked: 0, windowMs, max };
  limiterStats.set(name, stat);
  const check = (key, now) => {
    const arr = (buckets.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) {
      buckets.set(key, arr);
      return Math.max(1, Math.ceil((windowMs - (now - arr[0])) / 1000));
    }
    arr.push(now); buckets.set(key, arr);
    return 0;
  };
  const middleware = (req, res, next) => {
    if (req.method === 'OPTIONS') return next();
    stat.hits += 1;
    const now = Date.now();
    if (buckets.size > 20000) { // bound memory under IP spray
      for (const [k, arr] of buckets) if (!arr.length || now - arr[arr.length - 1] >= windowMs) buckets.delete(k);
    }
    const ip = clientIp(req) || 'unknown';
    // IP+account bucket (stops guessing one account) AND, when an
    // account is present, the account check uses the same max; the
    // plain-IP bucket uses 3x so shared NAT households are not locked
    // out by one member, while credential stuffing across accounts
    // from one IP still trips.
    const account = accountKey ? accountKey(req) : null;
    let retry = 0;
    const usedKeys = [];
    if (account) { retry = check(`${name}:acct:${ip}:${account}`, now); usedKeys.push(`${name}:acct:${ip}:${account}`); }
    if (!retry) {
      const ipKey = `${name}:ip:${ip}`;
      const arr = (buckets.get(ipKey) || []).filter((t) => now - t < windowMs);
      const cap = ipMax ?? (account ? max * 3 : max);
      if (arr.length >= cap) retry = Math.max(1, Math.ceil((windowMs - (now - arr[0])) / 1000));
      else { arr.push(now); buckets.set(ipKey, arr); usedKeys.push(ipKey); }
    }
    // v11.4.6: successful logins/registrations do not consume the
    // credential-guessing budget (households behind one NAT IP).
    if (!retry && skipSuccessful) {
      res.on('finish', () => {
        if (res.statusCode >= 400) return;
        for (const k of usedKeys) {
          const arr = buckets.get(k) || [];
          const idx = arr.indexOf(now);
          if (idx >= 0) arr.splice(idx, 1);
        }
      });
    }
    if (retry) {
      stat.blocked += 1;
      recordEvent('rate_limited', { limiter: name, path: req.path, ip: maskIp(ip), account: account || undefined });
      res.set('Retry-After', String(retry));
      return res.status(429).json({
        error: 'Too many attempts — please wait a few minutes and try again',
        code: 'rate_limited', retryAfterSec: retry,
      });
    }
    return next();
  };
  middleware.stats = stat;
  return middleware;
}
const rateLimitStats = () => Object.fromEntries(
  [...limiterStats.entries()].map(([k, v]) => [k, { ...v }]),
);

/* ---------------- PIN lockout (5 wrong = 15 min, server-side) -------- */
const PIN_MAX_FAILS = 5;
const PIN_LOCK_MS = 15 * 60 * 1000;
const pinState = new Map(); // userId -> {fails, lockedUntil}
function pinLockRemaining(userId, now = Date.now()) {
  const s = pinState.get(String(userId));
  if (!s?.lockedUntil) return 0;
  const left = s.lockedUntil - now;
  if (left <= 0) { pinState.delete(String(userId)); return 0; }
  return Math.ceil(left / 1000);
}
function pinFailed(userId, now = Date.now()) {
  const key = String(userId);
  const s = pinState.get(key) || { fails: 0, lockedUntil: 0 };
  s.fails += 1;
  if (s.fails >= PIN_MAX_FAILS) {
    s.lockedUntil = now + PIN_LOCK_MS;
    s.fails = 0;
    recordEvent('pin_lockout', { userId: key, minutes: PIN_LOCK_MS / 60000 });
  }
  pinState.set(key, s);
  return { fails: s.fails, lockedForSec: pinLockRemaining(key, now) };
}
const pinSucceeded = (userId) => pinState.delete(String(userId));
const activePinLockouts = (now = Date.now()) => [...pinState.entries()]
  .filter(([, s]) => s.lockedUntil > now)
  .map(([userId, s]) => ({ userId, unlocksAt: new Date(s.lockedUntil).toISOString() }));

/* ---------------- password policy ---------------- */
const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', 'passw0rd', '12345678', '123456789',
  '1234567890', 'qwerty123', 'qwertyuiop', 'letmein123', 'admin123', 'welcome1',
  'welcome123', 'iloveyou', 'football', 'baseball', 'sunshine', 'princess',
  'dragon123', 'monkey123', 'shadow123', 'master123', 'superman', 'batman123',
  'login123', 'starwars', 'whatever', 'freedom1', 'trustno1', 'telnexa123',
  'setupbox', 'setupbox123', 'abcd1234', 'aaaa1111', '11111111', '00000000',
  '1q2w3e4r', 'qazwsx123', 'zxcvbnm1', 'india123', 'london123', 'cricket123',
]);
function passwordProblem(password) {
  const pw = String(password || '');
  if (pw.length < 8) return 'Password must be at least 8 characters and include a letter and a number';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Password must be at least 8 characters and include a letter and a number';
  if (COMMON_PASSWORDS.has(pw.toLowerCase())) return 'That password is too common — please choose a less guessable one';
  if (/^(.)\1+$/.test(pw)) return 'That password is too easy to guess — please choose another';
  return null;
}

/* ---------------- SSRF guard ---------------- */
function isPrivateIp(ip) {
  const s = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIPv4(s)) {
    const [a, b] = s.split('.').map(Number);
    return a === 0 || a === 10 || a === 127
      || (a === 169 && b === 254) // link-local incl. cloud metadata 169.254.169.254
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19))
      || (a === 100 && b >= 64 && b <= 127) // CGNAT
      || a >= 224; // multicast / reserved
  }
  if (net.isIPv6(s)) {
    if (s === '::1' || s === '::') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return isPrivateIp(mapped[1]);
    // URL-normalised mapped form: ::ffff:7f00:1 == 127.0.0.1
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16); const lo = parseInt(mappedHex[2], 16);
      return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    const head = s.split(':')[0];
    const first = parseInt(head || '0', 16);
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if ((first & 0xff00) === 0xff00) return true; // multicast
    return false;
  }
  return true; // unparseable = not safe
}
const BLOCKED_HOSTS = new Set(['localhost', 'metadata.google.internal', 'metadata.goog']);
function parsePublicUrl(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch { return { error: 'That link is not a valid URL' }; }
  if (!['http:', 'https:'].includes(u.protocol)) return { error: 'Only http(s) links are allowed' };
  if (u.username || u.password) return { error: 'Links with embedded credentials are not allowed' };
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || BLOCKED_HOSTS.has(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    return { error: 'That link points to a private/internal address and is blocked' };
  }
  if ((net.isIP(host) && isPrivateIp(host))) {
    return { error: 'That link points to a private/internal address and is blocked' };
  }
  return { url: u };
}
/** Sync check (no DNS) — for stored logo/image URLs. */
const publicUrlProblem = (raw) => parsePublicUrl(raw).error || null;

/** Full check incl. DNS: every resolved address must be public. */
async function assertPublicUrl(raw, lookup = (h) => dns.lookup(h, { all: true })) {
  const { url, error } = parsePublicUrl(raw);
  if (error) { const e = new Error(error); e.status = 400; e.code = 'ssrf_blocked'; throw e; }
  if (!net.isIP(url.hostname)) {
    let addrs;
    try { addrs = await lookup(url.hostname); } catch {
      const e = new Error('That link host could not be resolved'); e.status = 400; e.code = 'ssrf_blocked'; throw e;
    }
    const list = Array.isArray(addrs) ? addrs : [addrs];
    if (!list.length || list.some((a) => isPrivateIp(a.address || a))) {
      const e = new Error('That link points to a private/internal address and is blocked');
      e.status = 400; e.code = 'ssrf_blocked'; throw e;
    }
  }
  return url;
}
/** fetch() for user-supplied URLs: SSRF-checked, redirects re-checked.
 * Note: DNS is re-resolved by fetch itself, so a hostile DNS server
 * could still rebind between check and connect (TOCTOU) — the check
 * blocks the practical attacks (metadata/private literals + names
 * resolving private); pinning the resolved IP would need a custom
 * agent and is out of scope for this single-container app. */
async function safeFetch(rawUrl, opts = {}, { lookup, fetchImpl = fetch, maxRedirects = 3 } = {}) {
  let current = String(rawUrl);
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const url = await assertPublicUrl(current, lookup);
    const res = await fetchImpl(url.toString(), { ...opts, redirect: 'manual' });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers?.get ? res.headers.get('location') : res.headers?.location;
      if (!loc) return res;
      if (hop === maxRedirects) {
        const e = new Error('That link redirects too many times'); e.status = 400; e.code = 'ssrf_blocked'; throw e;
      }
      current = new URL(loc, url).toString();
      continue;
    }
    return res;
  }
  throw new Error('unreachable');
}

/* ---------------- sessions / new-device detection ---------------- */
const deviceKey = (req) => {
  const raw = String(req.headers['x-device-id'] || '').trim().slice(0, 120);
  const seed = raw || `${req.headers['user-agent'] || ''}|${clientIp(req)}`;
  return crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16);
};
/** Merge a login into staffMeta.sessions (cap 10). Returns
 * {sessions, isNewDevice, previous} — previous = session before this. */
function noteLoginSession(meta, req, label) {
  const now = new Date().toISOString();
  const key = deviceKey(req);
  const prev = Array.isArray(meta?.sessions) ? meta.sessions : [];
  const existing = prev.find((s) => s.key === key);
  const previous = prev.filter((s) => s.key !== key)
    .sort((a, b) => String(b.lastSeenAt).localeCompare(String(a.lastSeenAt)))[0] || null;
  const entry = {
    key, label: label || 'Device', ip: maskIp(clientIp(req)),
    country: String(req.headers['cf-ipcountry'] || req.headers['x-vercel-ip-country'] || '') || null,
    firstSeenAt: existing?.firstSeenAt || now, lastSeenAt: now,
  };
  const sessions = [entry, ...prev.filter((s) => s.key !== key)].slice(0, 10);
  return { sessions, isNewDevice: !existing && prev.length > 0, previous, entry };
}

module.exports = {
  buildCsp, CSP_DIRECTIVES, PERMISSIONS_POLICY, HSTS_VALUE, securityHeaders, headersStatus,
  recordEvent, events: () => [...events], maskIp, clientIp,
  createRateLimiter, rateLimitStats,
  PIN_MAX_FAILS, PIN_LOCK_MS, pinLockRemaining, pinFailed, pinSucceeded, activePinLockouts,
  COMMON_PASSWORDS, passwordProblem,
  isPrivateIp, parsePublicUrl, publicUrlProblem, assertPublicUrl, safeFetch,
  deviceKey, noteLoginSession,
};
