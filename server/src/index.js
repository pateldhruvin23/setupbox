'use strict';
require('dotenv').config();
const express = require('express');
const http = require('http');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { createStore, code } = require('./store');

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
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: corsOrigins } });

/* ---------- helpers ---------- */
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  console.error(e);
  res.status(e.status || 500).json({ error: e.message || 'Server error' });
});
const fail = (status, message) => Object.assign(new Error(message), { status });
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });
const sign = (u) => jwt.sign({ sub: u.id, email: u.email, role: u.role }, JWT_SECRET, { expiresIn: '7d' });

function auth(req, _res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return next(fail(401, 'Login required'));
  try { req.user = jwt.verify(token, JWT_SECRET); req.user.id = req.user.sub; next(); }
  catch { next(fail(401, 'Invalid or expired token')); }
}
function optionalAuth(req, _res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (token) { try { req.user = jwt.verify(token, JWT_SECRET); req.user.id = req.user.sub; } catch { /* ignore */ } }
  next();
}

/** Extract a YouTube video id from a URL or bare id. Works with no API key. */
function youtubeId(input = '') {
  const s = String(input).trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  const m = s.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/);
  return m ? m[1] : null;
}

const ROLE_RANK = { viewer: 1, remote: 2, editor: 3, owner: 4 };
async function requireChannelRole(userId, channelId, minRole) {
  const member = await store.getMember(channelId, userId);
  if (!member || ROLE_RANK[member.role] < ROLE_RANK[minRole]) throw fail(403, 'You do not have access to this channel');
  return member;
}

/** Broadcast current playback + channel/shows to everyone watching a TV. */
async function emitPlayback(tvId) {
  const payload = await nowPlaying(tvId);
  io.to(`tv:${tvId}`).emit('playback:change', payload);
  return payload;
}
async function nowPlaying(tvId) {
  const [tv, playback] = await Promise.all([store.getTv(tvId), store.getPlayback(tvId)]);
  let channel = null, shows = [];
  if (playback?.channelId) {
    channel = await store.getChannel(playback.channelId);
    shows = await store.listShows(playback.channelId);
  }
  return { tv, playback, channel, shows };
}

/** Apply a remote command. Last command wins; result is broadcast to all.
 *  opts.tvLocal: command came from the TV screen itself. The TV screen is
 *  only allowed volume / channel / previous-channel (enforced in the socket
 *  handler); it acts on the TV owner's channels, like a physical TV. */
async function applyRemoteCommand(userId, tvId, cmd = {}, opts = {}) {
  const tv = await store.getTv(tvId);
  if (!tv) throw fail(404, 'TV not found');
  if (!opts.tvLocal && !(await store.hasRemotePermission(tvId, userId))) throw fail(403, 'No remote access to this TV');
  const actorId = opts.tvLocal ? tv.ownerId : userId;
  const current = (await store.getPlayback(tvId)) || { playing: true, volume: 50, muted: false, channelId: null, showId: null, previousChannelId: null };
  const patch = { updatedBy: opts.tvLocal ? null : userId };

  // Switch channel, remembering where we came from for "previous channel".
  const switchTo = async (channelId, showId) => {
    if (actorId) await requireChannelRole(actorId, channelId, 'viewer');
    const shows = await store.listShows(channelId);
    if (current.channelId && current.channelId !== channelId) patch.previousChannelId = current.channelId;
    patch.channelId = channelId;
    patch.showId = showId || shows[0]?.id || null;
    patch.playing = true;
  };

  if (cmd.type === 'selectChannel') {
    await switchTo(cmd.channelId, cmd.showId);
  } else if (cmd.type === 'selectShow') {
    const show = await store.getShow(cmd.showId);
    if (!show) throw fail(404, 'Show not found');
    await switchTo(show.channelId, show.id);
  } else if (cmd.type === 'channelUp' || cmd.type === 'channelDown') {
    if (!actorId) throw fail(400, 'Pair this TV with your phone first, then add a channel in Admin');
    const channels = await store.listChannelsForUser(actorId);
    if (!channels.length) throw fail(400, 'No channels yet — create one in /admin');
    const idx = channels.findIndex((c) => c.id === current.channelId);
    const next = channels[(idx + (cmd.type === 'channelUp' ? 1 : -1) + channels.length) % channels.length];
    await switchTo(next.id);
  } else if (cmd.type === 'previousChannel') {
    if (!current.previousChannelId || current.previousChannelId === current.channelId) {
      throw fail(400, 'No previous channel yet — change channel once first');
    }
    await switchTo(current.previousChannelId); // switchTo stores current as the new previous, so Back toggles
  } else if (cmd.type === 'play') patch.playing = true;
  else if (cmd.type === 'pause') patch.playing = false;
  else if (cmd.type === 'togglePlay') patch.playing = !current.playing;
  else if (cmd.type === 'mute') patch.muted = true;
  else if (cmd.type === 'unmute') patch.muted = false;
  else if (cmd.type === 'toggleMute') patch.muted = !current.muted;
  else if (cmd.type === 'volume') { patch.volume = Math.max(0, Math.min(100, Number(cmd.volume ?? current.volume))); if (patch.volume > 0) patch.muted = false; }
  else if (cmd.type === 'volumeUp') { patch.volume = Math.min(100, current.volume + 5); patch.muted = false; }
  else if (cmd.type === 'volumeDown') { patch.volume = Math.max(0, current.volume - 5); if (patch.volume > 0) patch.muted = false; }
  else throw fail(400, `Unknown remote command: ${cmd.type}`);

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

/* ---------- channels & shows ---------- */
app.get('/api/channels', auth, wrap(async (req, res) => res.json({ channels: await store.listChannelsForUser(req.user.id) })));

app.post('/api/channels', auth, wrap(async (req, res) => {
  if (!req.body?.name) throw fail(400, 'Channel name is required');
  const channel = await store.createChannel({ ownerId: req.user.id, name: req.body.name, description: req.body.description || '' });
  res.status(201).json({ channel });
}));

app.get('/api/channels/:id', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'viewer');
  const channel = await store.getChannel(req.params.id);
  res.json({ channel, shows: await store.listShows(req.params.id), members: await store.listMembers(req.params.id) });
}));

app.patch('/api/channels/:id', auth, wrap(async (req, res) => {
  await requireChannelRole(req.user.id, req.params.id, 'editor');
  const channel = await store.updateChannel(req.params.id, { name: req.body.name, description: req.body.description });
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

app.post('/api/channels/join', auth, wrap(async (req, res) => {
  const channel = await store.findChannelByShareCode(String(req.body?.shareCode || '').trim().toUpperCase());
  if (!channel) throw fail(404, 'Share code not found');
  const role = ['viewer', 'remote', 'editor'].includes(req.body?.role) ? req.body.role : 'viewer';
  const member = await store.addMember(channel.id, req.user.id, role);
  io.to(`channel:${channel.id}`).emit('channel:updated', { channel });
  res.json({ channel, member });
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
    durationSec: req.body.durationSec ?? null,
    sortOrder: req.body.sortOrder || 0,
  });
  io.to(`channel:${req.params.id}`).emit('show:updated', { show });
  res.status(201).json({ show });
}));

app.patch('/api/shows/:id', auth, wrap(async (req, res) => {
  const existing = await store.getShow(req.params.id);
  if (!existing) throw fail(404, 'Show not found');
  await requireChannelRole(req.user.id, existing.channelId, 'editor');
  const patch = { ...req.body };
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
  if (token) { try { const p = jwt.verify(token, JWT_SECRET); socket.userId = p.sub; } catch { /* TV may be anonymous */ } }
  next();
});

io.on('connection', (socket) => {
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
      // The TV screen itself (often not logged in) may ONLY change volume,
      // change channel, or go to the previous channel. Everything else —
      // play/pause, mute, picking a channel/show — needs a logged-in phone.
      const TV_LOCAL_COMMANDS = ['volumeUp', 'volumeDown', 'channelUp', 'channelDown', 'previousChannel'];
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

/* ---------- demo seed (in-memory mode only) ---------- */
async function seedDemo() {
  if (store.mode !== 'memory' || await store.findUserByEmail('demo@example.com')) return;
  const user = await store.createUser({
    email: 'demo@example.com', name: 'Demo', role: 'admin',
    passwordHash: await bcrypt.hash('demo1234', 10),
  });
  const channel = await store.createChannel({ ownerId: user.id, name: 'Demo Channel', description: 'Edit or delete me in /admin' });
  await store.createShow({ channelId: channel.id, title: 'Demo video — replace with your own YouTube link', youtubeVideoId: 'aqz-KE-bpKQ', youtubeUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' });
  console.log('Demo login (in-memory mode): demo@example.com / demo1234');
}

store.init()
  .then(seedDemo)
  .then(() => server.listen(PORT, () => {
    console.log(`Set-top-box server on http://localhost:${PORT}  (data: ${store.mode})`);
    if (store.mode === 'memory') console.log('No DATABASE_URL set — demo/in-memory mode, data resets on restart.');
  }))
  .catch((e) => { console.error('Failed to start:', e.message); process.exit(1); });
