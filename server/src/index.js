'use strict';
require('dotenv').config();
const express = require('express');
const http = require('http');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { createStore, code } = require('./store');
const { computeSchedule, nextStartForShow, reminderDue, parseScheduleTime } = require('./schedule');
const { youtubeId, parsePlaylistId, parseIsoDuration } = require('./youtube');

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
app.use(express.json({ limit: '512kb' })); // room for base64 channel logos

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: corsOrigins } });

/* ---------- helpers ---------- */
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  console.error(e);
  res.status(e.status || 500).json({ error: e.message || 'Server error' });
});
const fail = (status, message) => Object.assign(new Error(message), { status });
const parseTheme = (t) => {
  if (!t) return null;
  if (typeof t === 'object') return t;
  try { return JSON.parse(t); } catch { return null; }
};
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, theme: parseTheme(u.theme) });
const sign = (u) => jwt.sign({ sub: u.id, email: u.email, role: u.role }, JWT_SECRET, { expiresIn: '7d' });

function auth(req, _res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return next(fail(401, 'Login required'));
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.type === 'guest') return next(fail(401, 'Guest token cannot be used here'));
    req.user = payload; req.user.id = payload.sub; next();
  } catch { next(fail(401, 'Invalid or expired token')); }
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
function optionalAuth(req, _res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (token) {
    try {
      const payload = jwt.verify(token, JWT_SECRET);
      if (payload.type !== 'guest') { req.user = payload; req.user.id = payload.sub; }
    } catch { /* ignore */ }
  }
  next();
}

const ROLE_RANK = { viewer: 1, remote: 2, editor: 3, owner: 4 };
async function requireChannelRole(userId, channelId, minRole) {
  const member = await store.getMember(channelId, userId);
  if (!member || ROLE_RANK[member.role] < ROLE_RANK[minRole]) throw fail(403, 'You do not have access to this channel');
  return member;
}

/* ----- channel field validation (number / logo / public) ----- */
function validateChannelFields(body = {}) {
  const patch = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.description !== undefined) patch.description = body.description;
  if (body.channelNumber !== undefined && body.channelNumber !== null && body.channelNumber !== '') {
    const n = Number(body.channelNumber);
    if (!Number.isInteger(n) || n < 1 || n > 9999) throw fail(400, 'Channel number must be a whole number between 1 and 9999');
    patch.channelNumber = n;
  }
  if (body.logoUrl !== undefined) {
    const logo = String(body.logoUrl || '');
    if (logo.length > 280000) throw fail(400, 'Logo image is too large (max ~200KB)');
    if (logo && !/^https?:\/\//i.test(logo) && !/^data:image\/[\w.+-]+;base64,/i.test(logo)) {
      throw fail(400, 'Logo must be an http(s) URL or an uploaded image');
    }
    patch.logoUrl = logo;
  }
  if (body.isPublic !== undefined) patch.isPublic = !!body.isPublic;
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

/** Broadcast current playback + channel/shows to everyone watching a TV. */
async function emitPlayback(tvId) {
  const payload = await nowPlaying(tvId);
  io.to(`tv:${tvId}`).emit('playback:change', payload);
  return payload;
}
async function nowPlaying(tvId) {
  const [tv, playback] = await Promise.all([store.getTv(tvId), store.getPlayback(tvId)]);
  let channel = null, shows = [], schedule = null, ownerTheme = null;
  if (playback?.channelId) {
    channel = await store.getChannel(playback.channelId);
    shows = await store.listShows(playback.channelId);
    schedule = computeSchedule(shows);
  }
  if (tv?.ownerId) {
    const owner = await store.findUserById(tv.ownerId);
    ownerTheme = parseTheme(owner?.theme);
  }
  const lastActor = playback?.lastActorName
    ? { name: playback.lastActorName, action: playback.lastAction || '', at: playback.updatedAt || null }
    : null;
  return { tv, playback, channel, shows, schedule, ownerTheme, lastActor };
}

/** Check a guest session row is still usable; throws with a clear message. */
function assertGuestUsable(session, tvId) {
  if (!session || (tvId && session.tvId !== tvId)) throw fail(403, 'Guest access is not valid for this TV');
  if (session.revoked) throw fail(403, 'Guest access has been revoked by the owner');
  if (new Date(session.expiresAt) <= new Date()) throw fail(403, 'Guest access has expired');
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
  const patch = { updatedBy };
  let action = '';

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
  } else if (cmd.type === 'setQuality') {
    const quality = String(cmd.quality ?? '');
    if (!['auto', '360', '480', '720', '1080'].includes(quality)) throw fail(400, 'Quality must be auto, 360, 480, 720 or 1080');
    patch.quality = quality;
    action = quality === 'auto' ? 'quality auto' : `quality ${quality}p`;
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

  patch.lastActorName = actorName;
  patch.lastAction = action;
  await store.setPlayback(tvId, patch);
  return emitPlayback(tvId);
}

/* ---------- health / auth ---------- */
app.get('/api/health', (_req, res) => res.json({ ok: true, mode: store.mode, youtubeSearch: !!process.env.YOUTUBE_API_KEY }));

app.post('/api/auth/register', wrap(async (req, res) => {
  const { email, password, name } = req.body || {};
  if (!email || !password || password.length < 6) throw fail(400, 'Email and a password of 6+ characters are required');
  if (await store.findUserByEmail(email.toLowerCase())) throw fail(409, 'That email is already registered');
  const user = await store.createUser({
    email: email.toLowerCase(), name: name || '',
    passwordHash: await bcrypt.hash(password, 10),
    role: req.body.role === 'admin' ? 'admin' : 'user', // demo convenience; lock this down in production
  });
  res.status(201).json({ token: sign(user), user: publicUser(user) });
}));

app.post('/api/auth/login', wrap(async (req, res) => {
  const { email, password } = req.body || {};
  const user = email && await store.findUserByEmail(String(email).toLowerCase());
  if (!user || !(await bcrypt.compare(password || '', user.passwordHash))) throw fail(401, 'Wrong email or password');
  res.json({ token: sign(user), user: publicUser(user) });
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
app.get('/api/channels', auth, wrap(async (req, res) => res.json({ channels: await store.listChannelsForUser(req.user.id) })));

// EPG: every channel the user can see, with shows + today's schedule.
app.get('/api/epg', auth, wrap(async (req, res) => {
  const channels = await store.listChannelsForUser(req.user.id); // sorted by number
  const withGuide = await Promise.all(channels.map(async (channel) => {
    const shows = await store.listShows(channel.id);
    return { ...channel, shows, schedule: computeSchedule(shows) };
  }));
  res.json({ generatedAt: new Date().toISOString(), channels: withGuide });
}));

// Import a YouTube playlist as a channel (or into an existing channel).
app.post('/api/channels/import-playlist', auth, wrap(async (req, res) => {
  if (!process.env.YOUTUBE_API_KEY) {
    throw fail(501, 'YOUTUBE_API_KEY is not set in server/.env — playlist import needs a YouTube API key (manual YouTube URL entry still works)');
  }
  const playlistId = parsePlaylistId(req.body?.playlistUrl || req.body?.playlistId || '');
  if (!playlistId) throw fail(400, 'Paste a YouTube playlist URL (with list=...) or a playlist id starting with PL');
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
      if (videoId) items.push({ videoId, title: item.snippet?.title || `YouTube ${videoId}` });
      if (items.length >= 100) break;
    }
    pageToken = data.nextPageToken || '';
    if (!pageToken) break;
  }
  if (!items.length) throw fail(400, 'That playlist has no videos we can import (is it public?)');

  // Durations (and fresher titles) in batches of 50.
  const details = new Map();
  for (let i = 0; i < items.length; i += 50) {
    const ids = items.slice(i, i + 50).map((x) => x.videoId).join(',');
    const data = await api(`videos?part=contentDetails,snippet&id=${encodeURIComponent(ids)}`);
    for (const v of data.items || []) {
      details.set(v.id, { durationSec: parseIsoDuration(v.contentDetails?.duration), title: v.snippet?.title });
    }
  }

  let channel;
  if (req.body?.channelId) {
    await requireChannelRole(req.user.id, req.body.channelId, 'editor');
    channel = await store.getChannel(req.body.channelId);
  } else {
    channel = await store.createChannel({
      ownerId: req.user.id,
      name: req.body?.name || 'Imported playlist',
      description: 'Imported from a YouTube playlist',
    });
  }
  const existing = await store.listShows(channel.id);
  let sortOrder = existing.reduce((max, s) => Math.max(max, s.sortOrder || 0), -1) + 1;
  let added = 0;
  for (const item of items) {
    const d = details.get(item.videoId) || {};
    await store.createShow({
      channelId: channel.id,
      title: d.title || item.title,
      youtubeVideoId: item.videoId,
      youtubeUrl: `https://www.youtube.com/watch?v=${item.videoId}`,
      durationSec: d.durationSec ?? null,
      sortOrder: sortOrder++,
    });
    added += 1;
  }
  io.to(`channel:${channel.id}`).emit('channel:updated', { channel });
  res.status(201).json({ channel, added });
}));

app.post('/api/channels', auth, wrap(async (req, res) => {
  if (!req.body?.name) throw fail(400, 'Channel name is required');
  const fields = validateChannelFields(req.body);
  await assertChannelNumberFree(req.user.id, fields.channelNumber, null);
  const channel = await store.createChannel({
    ownerId: req.user.id, name: req.body.name, description: req.body.description || '',
    channelNumber: fields.channelNumber, logoUrl: fields.logoUrl || '', isPublic: !!fields.isPublic,
  });
  res.status(201).json({ channel });
}));

app.post('/api/channels/join', auth, wrap(async (req, res) => {
  const channel = await store.findChannelByShareCode(String(req.body?.shareCode || '').trim().toUpperCase());
  if (!channel) throw fail(404, 'Share code not found');
  const role = ['viewer', 'remote', 'editor'].includes(req.body?.role) ? req.body.role : 'viewer';
  const member = await store.addMember(channel.id, req.user.id, role);
  io.to(`channel:${channel.id}`).emit('channel:updated', { channel });
  res.json({ channel, member });
}));

app.get('/api/channels/:id', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'viewer');
  const channel = await store.getChannel(req.params.id);
  res.json({ channel, shows: await store.listShows(req.params.id), members: await store.listMembers(req.params.id) });
}));

app.patch('/api/channels/:id', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const existing = await store.getChannel(req.params.id);
  if (!existing) throw fail(404, 'Channel not found');
  const patch = validateChannelFields(req.body || {});
  if (patch.channelNumber !== undefined) {
    await assertChannelNumberFree(existing.ownerId, patch.channelNumber, existing.id);
  }
  const channel = await store.updateChannel(req.params.id, patch);
  io.to(`channel:${channel.id}`).emit('channel:updated', { channel });
  res.json({ channel });
}));

app.delete('/api/channels/:id', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'owner');
  await store.deleteChannel(req.params.id);
  io.to(`channel:${req.params.id}`).emit('channel:updated', { channel: null, deletedId: req.params.id });
  res.json({ ok: true });
}));

// Share: owner/editor gets the code; anyone logged in can join with it.
app.post('/api/channels/:id/share', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  let channel = await store.getChannel(req.params.id);
  if (req.body?.regenerate) channel = await store.updateChannel(channel.id, { shareCode: code(8) });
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
  res.json({ shows: await store.listShows(req.params.id) });
}));

app.post('/api/channels/:id/shows', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const videoId = youtubeId(req.body?.youtubeUrl || req.body?.youtubeVideoId || '');
  if (!videoId) throw fail(400, 'Paste a valid YouTube URL or video id');
  const show = await store.createShow({
    channelId: req.params.id,
    title: req.body.title || `YouTube ${videoId}`,
    youtubeVideoId: videoId,
    youtubeUrl: req.body.youtubeUrl || `https://www.youtube.com/watch?v=${videoId}`,
    startTime: req.body.startTime || null,
    scheduleTime: validateScheduleTime(req.body.scheduleTime) ?? null,
    durationSec: validateDurationSec(req.body.durationSec) ?? null,
    sortOrder: req.body.sortOrder || 0,
  });
  io.to(`channel:${req.params.id}`).emit('show:updated', { show });
  res.status(201).json({ show });
}));

app.patch('/api/shows/:id', auth, wrap(async (req, res) => {
  const existing = await store.getShow(req.params.id);
  if (!existing) throw fail(404, 'Show not found');
  await requireChannelRole(req.user.id, existing.channelId, 'editor');
  const patch = {};
  for (const k of ['title', 'youtubeUrl', 'youtubeVideoId', 'startTime', 'sortOrder']) {
    if (req.body?.[k] !== undefined) patch[k] = req.body[k];
  }
  if (req.body?.scheduleTime !== undefined) patch.scheduleTime = validateScheduleTime(req.body.scheduleTime);
  if (req.body?.durationSec !== undefined) patch.durationSec = validateDurationSec(req.body.durationSec);
  if (patch.youtubeUrl || patch.youtubeVideoId) {
    patch.youtubeVideoId = youtubeId(patch.youtubeUrl || patch.youtubeVideoId);
    if (!patch.youtubeVideoId) throw fail(400, 'Invalid YouTube URL/id');
  }
  const show = await store.updateShow(req.params.id, patch);
  io.to(`channel:${show.channelId}`).emit('show:updated', { show });
  res.json({ show });
}));

app.delete('/api/shows/:id', auth, wrap(async (req, res) => {
  const existing = await store.getShow(req.params.id);
  if (!existing) throw fail(404, 'Show not found');
  await requireChannelRole(req.user.id, existing.channelId, 'editor');
  await store.deleteShow(req.params.id);
  io.to(`channel:${existing.channelId}`).emit('show:updated', { show: null, deletedId: req.params.id });
  res.json({ ok: true });
}));

/* ---------- channel store (public channels) ---------- */
app.get('/api/store', auth, wrap(async (req, res) => {
  const channels = await store.listPublicChannels(req.query.q || '');
  res.json({ channels: channels.map((c) => ({ ...c, isMine: c.ownerId === req.user.id })) });
}));

app.post('/api/store/:id/add', auth, wrap(async (req, res) => {
  const source = await store.getChannel(req.params.id);
  if (!source || !source.isPublic) throw fail(404, 'Public channel not found');
  if (source.ownerId === req.user.id) throw fail(400, 'That channel is already yours');
  const channel = await store.createChannel({
    ownerId: req.user.id, name: source.name, description: source.description || '',
    logoUrl: source.logoUrl || '', isPublic: false,
  });
  const shows = await store.listShows(source.id);
  for (const s of shows) {
    await store.createShow({
      channelId: channel.id, title: s.title, youtubeVideoId: s.youtubeVideoId,
      youtubeUrl: s.youtubeUrl, startTime: s.startTime || null,
      scheduleTime: s.scheduleTime || null, durationSec: s.durationSec ?? null,
      sortOrder: s.sortOrder || 0,
    });
  }
  res.status(201).json({ channel, copiedShows: shows.length });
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
  const channels = tv.ownerId ? await store.listChannelsForUser(tv.ownerId) : [];
  res.json({ token, tv, channels });
}));

app.get('/api/guest/channels', guestAuth, wrap(async (req, res) => {
  const session = await store.getGuestById(req.guest.guestId);
  assertGuestUsable(session, req.guest.tvId);
  const tv = await store.getTv(session.tvId);
  if (!tv) throw fail(404, 'TV not found');
  const channels = tv.ownerId ? await store.listChannelsForUser(tv.ownerId) : [];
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

/* ---------- YouTube search (server-side key only) ---------- */
app.get('/api/youtube/search', auth, wrap(async (req, res) => {
  if (!process.env.YOUTUBE_API_KEY) {
    throw fail(501, 'YOUTUBE_API_KEY is not set in server/.env — manual YouTube URL entry still works');
  }
  const q = encodeURIComponent(req.query.q || '');
  const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=10&q=${q}&key=${process.env.YOUTUBE_API_KEY}`;
  const r = await fetch(url);
  const data = await r.json();
  if (!r.ok) throw fail(502, data.error?.message || 'YouTube API error');
  res.json({
    results: (data.items || []).map((i) => ({
      videoId: i.id.videoId,
      title: i.snippet.title,
      channelTitle: i.snippet.channelTitle,
      thumbnail: i.snippet.thumbnails?.medium?.url,
      youtubeUrl: `https://www.youtube.com/watch?v=${i.id.videoId}`,
    })),
  });
}));

app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message || 'Server error' }));

/* ---------- Socket.IO realtime ---------- */
io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (token) {
    try {
      const p = jwt.verify(token, JWT_SECRET);
      if (p.type === 'guest') socket.guest = { guestId: p.guestId, tvId: p.tvId, name: p.name || '' };
      else socket.userId = p.sub;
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
  socket.on('remote:command', async ({ tvId, command } = {}, ack) => {
    try {
      if (socket.guest) {
        // Guest remote: session re-checked inside applyRemoteCommand.
        const payload = await applyRemoteCommand(null, tvId, command || {}, { guest: socket.guest });
        return ack?.({ ok: true, payload });
      }
      // The TV screen itself (often not logged in) may ONLY change volume,
      // change channel, go to the previous channel, or advance to the next
      // show when a video ends. Everything else — play/pause, mute, picking
      // a channel/show, quality, guide — needs a logged-in phone.
      const TV_LOCAL_COMMANDS = ['volumeUp', 'volumeDown', 'channelUp', 'channelDown', 'previousChannel', 'nextShow'];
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
        if (nowShow && nowShow.id !== playback.showId) {
          await store.setPlayback(tv.id, {
            showId: nowShow.id, playing: true, updatedBy: null,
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
    email: 'demo@example.com', name: 'Demo', role: 'admin',
    passwordHash: await bcrypt.hash('demo1234', 10),
    theme: { mode: 'dark', accent: 'violet' },
  });
  // Schedule times are relative to "now" so the guide always shows a
  // programme on now, one next, and more coming up.
  const demoChannels = [
    {
      name: 'Demo Channel', description: 'Edit or delete me in /admin',
      channelNumber: 101, isPublic: true,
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
