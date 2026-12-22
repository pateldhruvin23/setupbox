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
const { computeSchedule, nextStartForShow, reminderDue, parseScheduleTime } = require('./schedule');
const { youtubeId, parsePlaylistId, parseIsoDuration, parseChannelInput } = require('./youtube');
const {
  SOURCE_TYPES, normalizeSourceType, normalizeMediaType,
  resolveShowSource, titleFromSourceUrl,
} = require('./sources');

const PORT = process.env.PORT || 4000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-only-change-me';
const store = createStore();

const app = express();
// CLIENT_ORIGIN can be one URL or comma-separated list
// (e.g. https://setupbox.vercel.app,http://localhost:5173)
const corsOrigins = process.env.CLIENT_ORIGIN
  ? process.env.CLIENT_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean)
  : true;
app.use(cors({ origin: corsOrigins }));
app.use(express.json({ limit: '2mb' })); // room for 500KB base64 logos/avatars/posters (~667KB encoded)

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: corsOrigins } });

/* ---------- helpers ---------- */
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  if (!e.status || e.status === 500 || e.status === 502) console.error(e);
  res.status(e.status || 500).json({
    error: e.message || 'Server error',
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
const publicUser = (u) => ({
  id: u.id, email: u.email, name: u.name, role: u.role, theme: parseTheme(u.theme),
  avatar_url: u.avatarUrl || '', avatarUrl: u.avatarUrl || '',
  email_verified: !!u.emailVerified, emailVerified: !!u.emailVerified,
  created_at: u.createdAt || null, createdAt: u.createdAt || null,
});
// `ver` = users.token_version at sign time. Bumping token_version
// (logout-all / password change / reset) invalidates every older token.
const sign = (u) => jwt.sign(
  { sub: u.id, email: u.email, role: u.role, ver: Number(u.tokenVersion) || 0 },
  JWT_SECRET, { expiresIn: '7d' },
);

async function auth(req, _res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return next(fail(401, 'Login required'));
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.type === 'guest') return next(fail(401, 'Guest token cannot be used here'));
    const user = await store.findUserById(payload.sub);
    if (!user) return next(fail(401, 'Invalid or expired token'));
    if ((Number(payload.ver) || 0) !== (Number(user.tokenVersion) || 0)) {
      return next(fail(401, 'Session has been signed out — please log in again'));
    }
    req.user = payload; req.user.id = payload.sub; req.dbUser = user; next();
  } catch (e) { next(e.status ? e : fail(401, 'Invalid or expired token')); }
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
        if (user && (Number(payload.ver) || 0) === (Number(user.tokenVersion) || 0)) {
          req.user = payload; req.user.id = payload.sub; req.dbUser = user;
        }
      }
    } catch { /* ignore */ }
  }
  next();
}

/* ---------- rate limiting (simple, in-memory) ---------- */
const rateBuckets = new Map();
function rateLimit({ max = 10, windowMs = 15 * 60 * 1000 } = {}) {
  return (req, _res, next) => {
    const email = String(req.body?.email || req.dbUser?.email || '').trim().toLowerCase();
    const key = `${req.ip || req.socket?.remoteAddress || 'unknown'}:${email}:${req.path}`;
    const now = Date.now();
    const hits = (rateBuckets.get(key) || []).filter((t) => now - t < windowMs);
    if (hits.length >= max) {
      return next(fail(429, 'Too many attempts — please wait a few minutes and try again'));
    }
    hits.push(now); rateBuckets.set(key, hits);
    next();
  };
}
const authRateLimit = rateLimit();

/* ---------- email (verification / password reset) ---------- */
const emailConfigured = () => !!(process.env.SMTP_HOST && process.env.SMTP_FROM);
const appUrl = () => String(
  process.env.APP_URL || String(process.env.CLIENT_ORIGIN || '').split(',')[0] || 'http://localhost:5173',
).replace(/\/+$/, '');
const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('hex');

/**
 * Send mail via SMTP when configured. Without SMTP, log the link
 * server-side in non-production/demo mode only (never returned via API),
 * so local/demo flows still work. Returns true if an email was sent.
 */
async function sendLinkEmail(to, subject, link, intro) {
  if (emailConfigured()) {
    try {
      const nodemailer = require('nodemailer');
      const port = Number(process.env.SMTP_PORT) || 587;
      const transport = nodemailer.createTransport({
        host: process.env.SMTP_HOST, port, secure: port === 465,
        ...(process.env.SMTP_USER
          ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '' } } : {}),
      });
      await transport.sendMail({
        from: process.env.SMTP_FROM, to, subject,
        text: `${intro}\n\n${link}\n\nIf you did not request this, you can ignore this email.`,
      });
      return true;
    } catch (e) {
      console.error('Failed to send email:', e.message);
      return false;
    }
  }
  if (process.env.NODE_ENV !== 'production' || store.mode === 'memory') {
    console.log(`[email] ${subject} for ${to}: ${link}`);
  } else {
    console.warn('[email] SMTP is not configured — cannot send:', subject, 'to', to);
  }
  return false;
}

async function issueVerification(user) {
  const token = newToken();
  const updated = await store.updateUser(user.id, {
    verificationTokenHash: hashToken(token),
    verificationExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  });
  const emailSent = await sendLinkEmail(
    user.email, 'Verify your SetupBox email',
    `${appUrl()}/verify-email?token=${token}`,
    'Welcome to SetupBox — confirm this email address to unlock sharing, public channels and guest access. The link expires in 24 hours.',
  );
  return { user: updated || user, emailSent };
}

function requireVerified(req) {
  if (!req.dbUser?.emailVerified) {
    throw fail(403, 'Please verify your email first — check your inbox for the verification link', 'email_unverified');
  }
}

function validatePasswordStrength(password) {
  const pw = String(password || '');
  if (pw.length < 8 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
    throw fail(400, 'Password must be at least 8 characters and include a letter and a number');
  }
  return pw;
}

/** Logo/avatar: http(s) URL (sane length) or data URL up to 500KB decoded. */
const MAX_IMAGE_BYTES = 500 * 1024;
function validateImageField(value, label = 'Image') {
  const v = String(value ?? '').trim();
  if (!v) return '';
  const dataUrl = /^data:image\/[\w.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(v);
  if (dataUrl) {
    const bytes = Buffer.byteLength(dataUrl[1].replace(/\s/g, ''), 'base64');
    if (bytes > MAX_IMAGE_BYTES) {
      throw fail(413, `${label} image is too large (${Math.round(bytes / 1024)}KB) — max 500KB`);
    }
    return v;
  }
  if (/^https?:\/\//i.test(v)) {
    if (v.length > 2048) throw fail(400, `${label} URL is too long (max 2048 characters)`);
    return v;
  }
  throw fail(400, `${label} must be an http(s) URL or an uploaded image`);
}

const ROLE_RANK = { viewer: 1, remote: 2, editor: 3, owner: 4 };
async function requireChannelRole(userId, channelId, minRole) {
  const member = await store.getMember(channelId, userId);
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
    logoUrl: channel.logoUrl || '', logo_url: channel.logoUrl || '',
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
    channel: channel ? { ...channel, logoUrl: channel.logoUrl || '', logo_url: channel.logoUrl || '' } : null,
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
  if (body.name !== undefined && body.name !== null) patch.name = body.name;
  if (body.description !== undefined && body.description !== null) patch.description = body.description;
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
  return patch;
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
  const sourceUrl = show.sourceUrl || '';
  const posterUrl = show.posterUrl || '';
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
    seasonNumber, season_number: seasonNumber,
    episodeNumber, episode_number: episodeNumber,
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
    fields.title = String(body.title).trim().slice(0, 300);
  }
  const poster = pickField(body, ['poster_url', 'posterUrl', 'poster', 'thumbnail']);
  if (poster !== undefined) {
    fields.posterUrl = poster === null ? '' : validateImageField(poster, 'Poster');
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
  const [tv, playback] = await Promise.all([store.getTv(tvId), store.getPlayback(tvId)]);
  let channel = null, shows = [], schedule = null, ownerTheme = null;
  let screensaver = { ...SCREENSAVER_DEFAULTS };
  if (playback?.channelId) {
    channel = await store.getChannel(playback.channelId);
    if (channel) channel = { ...channel, logoUrl: channel.logoUrl || '', logo_url: channel.logoUrl || '' };
    shows = publicShows(await store.listShows(playback.channelId));
    schedule = computeSchedule(shows);
  }
  if (tv?.ownerId) {
    const owner = await store.findUserById(tv.ownerId);
    ownerTheme = parseTheme(owner?.theme);
    screensaver = screensaverSettingsOf(owner);
  }
  const lastActor = playback?.lastActorName
    ? { name: playback.lastActorName, action: playback.lastAction || '', at: playback.updatedAt || null }
    : null;
  return { tv, playback, channel, shows, schedule, ownerTheme, lastActor, screensaver, screensaverSettings: screensaver };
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

  // Owner can lock the remote: only the owner (and the TV screen itself)
  // may control the TV while locked. Guests are blocked too.
  if (tv.remoteLocked && !opts.tvLocal && (opts.guest || userId !== tv.ownerId)) {
    throw fail(403, 'Remote is locked by the owner');
  }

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
    patch.showId = showId || computeSchedule(shows).now?.show?.id || shows[0]?.id || null;
    patch.playing = true;
    patch.restartOverrideShowId = null; patch.restartOverrideAt = null;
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
    patch.restartOverrideShowId = null; patch.restartOverrideAt = null;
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
    if (!channels.length) throw fail(400, 'No channels yet — create one in /admin');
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
  else if (cmd.type === 'play') { patch.playing = true; action = 'pressed play'; }
  else if (cmd.type === 'pause') { patch.playing = false; action = 'paused'; }
  else if (cmd.type === 'togglePlay') { patch.playing = !current.playing; action = patch.playing ? 'pressed play' : 'paused'; }
  else if (cmd.type === 'mute') { patch.muted = true; action = 'muted'; }
  else if (cmd.type === 'unmute') { patch.muted = false; action = 'unmuted'; }
  else if (cmd.type === 'toggleMute') { patch.muted = !current.muted; action = patch.muted ? 'muted' : 'unmuted'; }
  else if (cmd.type === 'volume') {
    patch.volume = Math.max(0, Math.min(100, Number(cmd.volume ?? current.volume)));
    if (patch.volume > 0) patch.muted = false;
    action = `volume ${patch.volume}`;
  } else if (cmd.type === 'volumeUp') { patch.volume = Math.min(100, current.volume + 5); patch.muted = false; action = `volume ${patch.volume}`; }
  else if (cmd.type === 'volumeDown') {
    patch.volume = Math.max(0, current.volume - 5);
    if (patch.volume > 0) patch.muted = false;
    action = `volume ${patch.volume}`;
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
  return emitPlayback(tvId);
}

/* ---------- health / auth ---------- */
app.get('/api/health', (_req, res) => res.json({
  ok: true, mode: store.mode,
  sourceTypes: SOURCE_TYPES,
  youtubeSearch: !!process.env.YOUTUBE_API_KEY,
  emailConfigured: emailConfigured(),
}));

app.post('/api/auth/register', authRateLimit, wrap(async (req, res) => {
  const { email, password, name } = req.body || {};
  if (!email || !password || password.length < 6) throw fail(400, 'Email and a password of 6+ characters are required');
  const normalizedEmail = String(email).trim().toLowerCase();
  if (await store.findUserByEmail(normalizedEmail)) throw fail(409, 'That email is already registered');
  const created = await store.createUser({
    email: normalizedEmail, name: name || '',
    passwordHash: await bcrypt.hash(password, 10),
    role: req.body.role === 'admin' ? 'admin' : 'user', // demo convenience; lock this down in production
    emailVerified: false,
  });
  const { user, emailSent } = await issueVerification(created);
  res.status(201).json({
    token: sign(user), user: publicUser(user),
    verificationRequired: true, emailSent,
  });
}));

app.post('/api/auth/login', authRateLimit, wrap(async (req, res) => {
  const { email, password } = req.body || {};
  const user = email && await store.findUserByEmail(String(email).trim().toLowerCase());
  if (!user || !(await bcrypt.compare(password || '', user.passwordHash))) throw fail(401, 'Wrong email or password');
  res.json({ token: sign(user), user: publicUser(user), verificationRequired: !user.emailVerified });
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
      user.email, 'Reset your SetupBox password',
      `${appUrl()}/reset-password?token=${token}`,
      'Someone asked to reset the password for this SetupBox account. The link expires in 1 hour.',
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
    patch.name = String(req.body.name).trim().slice(0, 100);
  }
  const avatar = req.body?.avatar_url !== undefined ? req.body.avatar_url : req.body?.avatarUrl;
  if (avatar !== undefined && avatar !== null) patch.avatarUrl = validateImageField(avatar, 'Avatar');
  const user = await store.updateUser(req.user.id, patch);
  res.json({ user: publicUser(user) });
}));

app.post('/api/profile/change-password', auth, wrap(async (req, res) => {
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
  const user = await store.findUserById(req.user.id);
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

// EPG: every channel the user can see (owned, shared and subscribed),
// with shows + today's schedule.
app.get('/api/epg', auth, wrap(async (req, res) => {
  const channels = await store.listChannelsForUser(req.user.id); // sorted by number
  const withGuide = await Promise.all(channels.map(async (channel) => {
    const shows = publicShows(await store.listShows(channel.id));
    return { ...decorateChannel(channel, null, req.user.id), shows, schedule: computeSchedule(shows) };
  }));
  res.json({ generatedAt: new Date().toISOString(), channels: withGuide });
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
    channel = await store.createChannel({
      ownerId: req.user.id,
      name: req.body?.name || 'Imported playlist',
      description: 'Imported from a YouTube playlist',
    });
    member = { role: 'owner', source: 'owner' };
  }
  const existing = await store.listShows(channel.id);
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
  if (!req.body?.name) throw fail(400, 'Channel name is required');
  const fields = validateChannelFields(req.body);
  if (fields.isPublic) requireVerified(req);
  await assertChannelNumberFree(req.user.id, fields.channelNumber, null);
  const channel = await store.createChannel({
    ownerId: req.user.id, name: req.body.name, description: req.body.description || '',
    channelNumber: fields.channelNumber, logoUrl: fields.logoUrl || '', isPublic: !!fields.isPublic,
  });
  res.status(201).json({ channel: decorateChannel(channel, { role: 'owner', source: 'owner' }, req.user.id) });
}));

app.post('/api/channels/join', auth, wrap(async (req, res) => {
  const channel = await store.findChannelByShareCode(String(req.body?.shareCode || '').trim().toUpperCase());
  if (!channel) throw fail(404, 'Share code not found');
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
    shows: publicShows(await store.listShows(req.params.id)),
    members: await store.listMembers(req.params.id),
  });
}));

app.patch('/api/channels/:id', auth, wrap(async (req, res) => {
  const member = await requireChannelRole(req.user.id, req.params.id, 'editor');
  const existing = await store.getChannel(req.params.id);
  if (!existing) throw fail(404, 'Channel not found');
  const patch = validateChannelFields(req.body || {});
  if (patch.isPublic && !existing.isPublic) requireVerified(req);
  if (patch.channelNumber !== undefined) {
    await assertChannelNumberFree(existing.ownerId, patch.channelNumber, existing.id);
  }
  const channel = await store.updateChannel(req.params.id, patch);
  await emitChannelUpdated(channel);
  res.json({ channel: decorateChannel(channel, member, req.user.id) });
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
app.post('/api/channels/:id/share', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  requireVerified(req);
  let channel = await store.getChannel(req.params.id);
  if (!channel) throw fail(404, 'Channel not found');
  if (req.body?.regenerate) {
    channel = await store.updateChannel(channel.id, { shareCode: code(8) });
    await emitChannelUpdated(channel);
  }
  res.json({ shareCode: channel.shareCode, joinPath: `/admin?join=${channel.shareCode}` });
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
  res.json({ shows: publicShows(await store.listShows(req.params.id)) });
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
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const fields = parseShowCreate(req.body || {});
  const existing = await store.listShows(req.params.id);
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
  const shows = await store.reorderShows(req.params.id, orderedIds);
  show = shows.find((x) => x.id === show.id) || show;
  await emitShowUpdated(req.params.id, { show, shows });
  res.status(201).json({ show: publicShow(show), shows: publicShows(shows) });
}));

// Multi-add from search/playlist picks. Duplicates (already in channel
// or repeated in the batch) are skipped and reported, not an error.
app.post('/api/channels/:id/shows/bulk', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const videos = req.body?.videos;
  if (!Array.isArray(videos) || !videos.length) {
    throw fail(400, 'videos must be a non-empty array of {youtube_video_id|source_url, title, duration_sec, ...}');
  }
  if (videos.length > 100) throw fail(400, 'Add at most 100 videos at a time');
  const position = parsePosition(req.body || {});
  const existing = await store.listShows(req.params.id);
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
  const shows = added.length ? await store.reorderShows(req.params.id, orderedIds) : existing;
  const addedFinal = added.map((x) => shows.find((y) => y.id === x.id) || x);
  if (added.length) await emitShowUpdated(req.params.id, { shows, added: addedFinal });
  res.status(201).json({
    added: publicShows(addedFinal), addedCount: addedFinal.length,
    skipped, skippedCount: skipped.length, shows: publicShows(shows),
  });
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

/* ---------- channel store (public channels) ---------- */
app.get('/api/store', auth, wrap(async (req, res) => {
  const [channels, mine] = await Promise.all([
    store.listPublicChannels(req.query.q || ''),
    store.listChannelsForUser(req.user.id),
  ]);
  const mineById = new Map(mine.map((c) => [c.id, c]));
  res.json({
    channels: channels.map((c) => {
      const membership = mineById.get(c.id);
      return {
        ...decorateChannel(c, membership || null, req.user.id),
        showCount: c.showCount, ownerName: c.ownerName,
      };
    }),
  });
}));

// Adding from the store SUBSCRIBES (view-only membership, source='store')
// instead of copying: owner edits show up for subscribers immediately,
// and subscribers can never edit the channel or its shows.
app.post('/api/store/:id/add', auth, wrap(async (req, res) => {
  const channel = await store.getChannel(req.params.id);
  if (!channel || !channel.isPublic) throw fail(404, 'Public channel not found');
  if (channel.ownerId === req.user.id) throw fail(400, 'That channel is already yours');
  const existing = await store.getMember(channel.id, req.user.id);
  const member = await store.addMember(channel.id, req.user.id, 'viewer', 'store');
  await emitChannelUpdated(channel);
  io.to(`user:${req.user.id}`).emit('channel:updated', {
    channel: { ...channel, logoUrl: channel.logoUrl || '', logo_url: channel.logoUrl || '' },
  });
  res.status(existing ? 200 : 201).json({
    channel: decorateChannel(channel, member, req.user.id),
    member, subscribed: true, alreadyAdded: !!existing, copiedShows: 0,
    shows: publicShows(await store.listShows(channel.id)),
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
    nextStartsAt: shows.length ? nextStartForShow(shows, reminder.showId) : null,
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
  const tv = await store.findTvByPairingCode(String(req.body?.pairingCode || '').trim().toUpperCase());
  if (!tv) throw fail(404, 'Pairing code not found — check the code on the TV');
  if (!tv.ownerId) await store.updateTv(tv.id, { ownerId: req.user.id });
  else if (tv.ownerId !== req.user.id) await store.addRemotePermission(tv.id, req.user.id); // extra remote user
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
  const hours = Math.max(1, Math.min(24, Number(req.body?.hours) || 6));
  let guestCode = code(6);
  while (await store.getGuestByCode(guestCode)) guestCode = code(6);
  const session = await store.createGuestSession({
    tvId: tv.id, guestCode,
    pinHash: await bcrypt.hash(pin, 10),
    name: String(req.body?.name || '').trim().slice(0, 60),
    expiresAt: new Date(Date.now() + hours * 60 * 60 * 1000),
  });
  res.status(201).json({ guest: publicGuest(session), pin });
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
app.post('/api/guest/claim', wrap(async (req, res) => {
  const session = await store.getGuestByCode(String(req.body?.guestCode || '').trim().toUpperCase());
  if (!session) throw fail(404, 'Guest code not found — check the code from the TV owner');
  if (!(await bcrypt.compare(String(req.body?.pin || ''), session.pinHash))) throw fail(401, 'Wrong PIN');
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
  const channels = tv.ownerId
    ? (await store.listChannelsForUser(tv.ownerId)).map((c) => decorateChannel(c, null, tv.ownerId))
    : [];
  res.json({ token, tv, channels });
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

// Resolve a pasted channel URL / @handle / UC id to a channel object.
app.get('/api/youtube/resolve-channel', auth, wrap(async (req, res) => {
  requireYoutubeKey('YouTube channel lookup');
  const parsed = parseChannelInput(req.query.input || '');
  if (!parsed) {
    throw fail(400, 'Paste a YouTube channel URL (youtube.com/channel/UC..., youtube.com/@handle) or a bare @handle / UC id');
  }
  const channel = await ytCached(`resolve:${parsed.kind}:${parsed.value.toLowerCase()}`, async () => {
    const lookup = async (param) => {
      const data = await ytApi(`channels?part=snippet,statistics,contentDetails&${param}`);
      return (data.items || [])[0] || null;
    };
    let item = null;
    if (parsed.kind === 'id') item = await lookup(`id=${encodeURIComponent(parsed.value)}`);
    else if (parsed.kind === 'handle') item = await lookup(`forHandle=${encodeURIComponent(parsed.value)}`);
    else if (parsed.kind === 'username') item = await lookup(`forUsername=${encodeURIComponent(parsed.value)}`);
    else {
      // /c/name legacy custom URL: often the handle, else match customUrl
      // among channel search results for the name.
      item = await lookup(`forHandle=${encodeURIComponent(`@${parsed.value}`)}`);
      if (!item) {
        const search = await ytApi(
          `search?part=snippet&type=channel&maxResults=10&q=${encodeURIComponent(parsed.value)}`,
        );
        const ids = (search.items || []).map((i) => i.id?.channelId).filter(Boolean);
        const details = await ytChannelDetails(ids);
        const wanted = parsed.value.toLowerCase();
        item = [...details.values()].find((c) => {
          const custom = String(c.snippet?.customUrl || '').replace(/^@/, '').toLowerCase();
          return custom === wanted;
        }) || null;
      }
    }
    if (!item) throw fail(404, 'YouTube channel not found — check the URL or @handle');
    return ytChannel(item);
  });
  res.json({ channel });
}));

app.use((err, _req, res, _next) => {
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
        if (user && (Number(p.ver) || 0) === (Number(user.tokenVersion) || 0)) socket.userId = p.sub;
      }
    } catch { /* TV may be anonymous */ }
  }
  next();
});

io.on('connection', (socket) => {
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
  if (ticking) return;
  ticking = true;
  try {
    // 1) Scheduled channels: when the programme changes, follow it.
    const [tvs, playbacks] = await Promise.all([store.listAllTvs(), store.listAllPlayback()]);
    const playbackByTv = new Map(playbacks.map((p) => [p.tvId, p]));
    for (const tv of tvs) {
      const playback = playbackByTv.get(tv.id);
      if (!playback?.playing || !playback.channelId) continue;
      try {
        const shows = await store.listShows(playback.channelId);
        const schedule = computeSchedule(shows);
        if (schedule.mode !== 'scheduled') continue; // never force rotation switches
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
            lastActorName: 'Schedule', lastAction: 'Scheduled show started',
          });
          await emitPlayback(tv.id);
        }
      } catch (e) { console.error('schedule tick (tv)', e.message); }
    }

    // 2) Reminders: notify the user's sockets shortly before a show starts.
    const reminders = await store.listAllReminders();
    const showsByChannel = new Map();
    for (const reminder of reminders) {
      try {
        if (!showsByChannel.has(reminder.channelId)) {
          showsByChannel.set(reminder.channelId, await store.listShows(reminder.channelId));
        }
        const shows = showsByChannel.get(reminder.channelId);
        let result = reminderDue(reminder, shows);
        if (result.shouldReset) { // notified yesterday; arm it again for today
          await store.updateReminder(reminder.id, { notifiedAt: null });
          result = reminderDue({ ...reminder, notifiedAt: null }, shows);
        }
        if (result.due) {
          const show = shows.find((s) => s.id === reminder.showId);
          const channel = await store.getChannel(reminder.channelId);
          io.to(`user:${reminder.userId}`).emit('notification:reminder', {
            reminderId: reminder.id, showId: reminder.showId, channelId: reminder.channelId,
            title: show?.title || 'Show starting soon',
            message: `${show?.title || 'Your show'} starts soon${channel ? ` on ${channel.name}` : ''}`,
            startsAt: result.startsAt,
          });
          await store.updateReminder(reminder.id, { notifiedAt: new Date() });
        }
      } catch (e) { console.error('reminder tick', e.message); }
    }
  } catch (e) {
    console.error('background tick', e.message);
  } finally {
    ticking = false;
  }
}

/* ---------- demo seed (in-memory mode only) ---------- */
const hhmm = (offsetMinutes) => {
  const d = new Date(Date.now() + offsetMinutes * 60 * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
async function seedDemo() {
  if (store.mode !== 'memory' || await store.findUserByEmail('demo@example.com')) return;
  const user = await store.createUser({
    email: 'demo@example.com', name: 'Demo', role: 'admin', emailVerified: true,
    passwordHash: await bcrypt.hash('demo1234', 10),
    theme: { mode: 'dark', accent: 'violet' },
  });
  // Schedule times are relative to "now" so the guide always shows a
  // programme on now, one next, and more coming up.
  const demoChannels = [
    {
      name: 'Demo Channel', description: 'Edit or delete me in /admin',
      channelNumber: 101, isPublic: true, sampleMovie: true,
      logoUrl: 'https://picsum.photos/seed/setupbox101/200/200',
      shows: [
        ['Demo video — replace with your own YouTube link', 'aqz-KE-bpKQ', -10],
        ['YouTube Developers demo', 'M7lc1UVf-VE', 20],
        ['Nature documentary clip', 'LXb3EKWsInQ', 50],
      ],
    },
    {
      name: 'Music', description: 'Demo music channel',
      channelNumber: 102, isPublic: false,
      logoUrl: 'https://picsum.photos/seed/setupbox102/200/200',
      shows: [
        ['Lo-fi beats to relax to', 'jfKfPfyJRdk', -5],
        ['Classic music video', 'dQw4w9WgXcQ', 25],
        ['Demo video encore', 'aqz-KE-bpKQ', 55],
      ],
    },
    {
      name: 'Kids', description: 'Demo kids channel',
      channelNumber: 103, isPublic: false,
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
    });
    for (const [i, [title, videoId, offset]] of spec.shows.entries()) {
      await store.createShow({
        channelId: channel.id, title, youtubeVideoId: videoId,
        youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
        scheduleTime: hhmm(offset), durationSec: 1800, sortOrder: i,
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
      });
    }
  }
  console.log('Demo login (in-memory mode): demo@example.com / demo1234');
}

store.init()
  .then(seedDemo)
  .then(() => server.listen(PORT, () => {
    console.log(`Set-top-box server on http://localhost:${PORT}  (data: ${store.mode})`);
    if (store.mode === 'memory') console.log('No DATABASE_URL set — demo/in-memory mode, data resets on restart.');
    setInterval(backgroundTick, 20000).unref();
  }))
  .catch((e) => { console.error('Failed to start:', e.message); process.exit(1); });
