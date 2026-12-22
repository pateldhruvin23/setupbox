'use strict';
/**
 * Data layer with two implementations behind one interface:
 *  - DATABASE_URL set  -> PostgreSQL (source of truth, survives restarts)
 *  - DATABASE_URL empty -> in-memory Maps (demo mode, resets on restart)
 *
 * Realtime note: the DB stores the current state; Socket.IO pushes changes
 * to TVs/phones instantly. Clients never poll the DB.
 *
 * Channel numbers: auto-assigned per owner starting at 101 (owner max + 1).
 * Legacy rows with no number get a display fallback of 101 + index in the
 * owner's sorted channel list (listChannelsForUser), which is also what
 * select-by-number matches against.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const id = () => crypto.randomUUID();
const code = (len = 6) =>
  Array.from({ length: len }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[crypto.randomInt(32)]).join('');

const parseTheme = (t) => {
  if (!t) return null;
  if (typeof t === 'object') return t;
  try { return JSON.parse(t); } catch { return null; }
};

/** Sort by channel number (unnumbered last), then age; fill display numbers. */
function withDisplayNumbers(channels) {
  const sorted = [...channels].sort((a, b) =>
    (a.channelNumber ?? Infinity) - (b.channelNumber ?? Infinity) ||
    new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
  return sorted.map((c, i) => (c.channelNumber == null ? { ...c, channelNumber: 101 + i } : c));
}

/** Next free dial number for an owner, given their owned channels. */
function nextChannelNumber(ownedChannels) {
  const numbers = ownedChannels.map((c) => c.channelNumber).filter((n) => Number.isInteger(n));
  // 100 + count keeps auto numbers clear of the 101+index display fallback
  // used for legacy unnumbered channels.
  return Math.max(100, ...numbers, 100 + ownedChannels.length) + 1;
}

const PLAYBACK_DEFAULTS = {
  channelId: null, showId: null, playing: true, volume: 50, muted: false,
  quality: 'auto', actualQuality: null, guideOn: false, lastActorName: null, lastAction: null,
  previousChannelId: null, updatedBy: null,
  // restartShow: seekTo/restartAt tell the TV to seek to 0 once (keyed by
  // restartAt); restartOverride* stops the schedule tick switching away
  // from the restarted show until the next scheduled boundary.
  seekTo: null, restartAt: null, restartOverrideShowId: null, restartOverrideAt: null,
};

const parseJson = (t) => {
  if (!t) return null;
  if (typeof t === 'object') return t;
  try { return JSON.parse(t); } catch { return null; }
};

/* ---------------- in-memory implementation ---------------- */
function memoryStore() {
  const users = new Map(), channels = new Map(), shows = new Map(),
    tvs = new Map(), members = new Map(), playback = new Map(), remotePerms = new Set(),
    guests = new Map(), reminders = new Map();
  const mkey = (c, u) => `${c}:${u}`;
  const assignDefined = (row, patch) => {
    for (const [k, v] of Object.entries(patch || {})) if (v !== undefined) row[k] = v;
    return row;
  };
  return {
    mode: 'memory',
    async init() {},
    async createUser(u) {
      const row = {
        id: id(), theme: null, createdAt: new Date(), avatarUrl: '', emailVerified: false,
        tokenVersion: 0, verificationTokenHash: null, verificationExpiresAt: null,
        resetTokenHash: null, resetExpiresAt: null, screensaverSettings: null, ...u,
      };
      row.theme = parseTheme(row.theme);
      row.screensaverSettings = parseJson(row.screensaverSettings);
      row.avatarUrl = row.avatarUrl || '';
      row.emailVerified = !!row.emailVerified;
      row.tokenVersion = Number(row.tokenVersion) || 0;
      users.set(row.id, row); return row;
    },
    async findUserByEmail(email) { return [...users.values()].find((u) => u.email === email) || null; },
    async findUserById(uid) { return users.get(uid) || null; },
    async findUserByVerificationHash(hash) {
      return [...users.values()].find((u) => u.verificationTokenHash && u.verificationTokenHash === hash) || null;
    },
    async findUserByResetHash(hash) {
      return [...users.values()].find((u) => u.resetTokenHash && u.resetTokenHash === hash) || null;
    },
    async updateUser(uid, patch) { const u = users.get(uid); if (!u) return null; return assignDefined(u, patch); },
    async updateUserTheme(uid, theme) { const u = users.get(uid); if (!u) return null; u.theme = theme; return u; },
    async deleteUser(uid) {
      if (!users.has(uid)) return false;
      // Owned channels (and their shows/members/reminders) go with the user.
      for (const c of [...channels.values()].filter((x) => x.ownerId === uid)) {
        channels.delete(c.id);
        for (const [k, s] of shows) if (s.channelId === c.id) shows.delete(k);
        for (const [k, m] of members) if (m.channelId === c.id) members.delete(k);
        for (const [k, r] of reminders) if (r.channelId === c.id) reminders.delete(k);
      }
      // Owned TVs are deleted (playback/guests/permissions with them);
      // memberships, reminders and remote permissions elsewhere are removed.
      for (const t of [...tvs.values()].filter((x) => x.ownerId === uid)) {
        tvs.delete(t.id); playback.delete(t.id);
        for (const [k, g] of guests) if (g.tvId === t.id) guests.delete(k);
        for (const k of [...remotePerms]) if (k.startsWith(`${t.id}:`)) remotePerms.delete(k);
      }
      for (const [k, m] of members) if (m.userId === uid) members.delete(k);
      for (const [k, r] of reminders) if (r.userId === uid) reminders.delete(k);
      for (const k of [...remotePerms]) if (k.endsWith(`:${uid}`)) remotePerms.delete(k);
      users.delete(uid);
      return true;
    },

    async createChannel(c) {
      const owned = [...channels.values()].filter((x) => x.ownerId === c.ownerId);
      const row = {
        id: id(), shareCode: code(8), createdAt: new Date(), description: '',
        channelNumber: c.channelNumber ?? nextChannelNumber(owned),
        logoUrl: c.logoUrl || '', isPublic: !!c.isPublic, ...c,
      };
      if (row.channelNumber == null) row.channelNumber = nextChannelNumber(owned);
      row.logoUrl = row.logoUrl || ''; row.isPublic = !!row.isPublic;
      channels.set(row.id, row);
      members.set(mkey(row.id, row.ownerId), { channelId: row.id, userId: row.ownerId, role: 'owner', source: 'owner' });
      return row;
    },
    async getChannel(cid) { return channels.get(cid) || null; },
    async findChannelByShareCode(sc) { return [...channels.values()].find((c) => c.shareCode === sc) || null; },
    async listChannelsForUser(uid) {
      const ids = [...members.values()].filter((m) => m.userId === uid).map((m) => m.channelId);
      const list = ids.map((cid) => channels.get(cid)).filter(Boolean)
        .map((c) => {
          const m = members.get(mkey(c.id, uid));
          return { ...c, myRole: m.role, source: m.source || 'share', memberSource: m.source || 'share' };
        });
      return withDisplayNumbers(list);
    },
    async listPublicChannels(q = '') {
      const needle = String(q || '').trim().toLowerCase();
      return [...channels.values()]
        .filter((c) => c.isPublic)
        .filter((c) => !needle || c.name.toLowerCase().includes(needle) || (c.description || '').toLowerCase().includes(needle))
        .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
        .map((c) => ({
          ...c,
          showCount: [...shows.values()].filter((s) => s.channelId === c.id).length,
          ownerName: users.get(c.ownerId)?.name || users.get(c.ownerId)?.email?.split('@')[0] || '',
        }));
    },
    async updateChannel(cid, patch) { const c = channels.get(cid); if (!c) return null; return assignDefined(c, patch); },
    async deleteChannel(cid) {
      channels.delete(cid);
      for (const [k, s] of shows) if (s.channelId === cid) shows.delete(k);
      for (const [k, m] of members) if (m.channelId === cid) members.delete(k);
      for (const [k, r] of reminders) if (r.channelId === cid) reminders.delete(k);
    },
    async addMember(channelId, userId, role, source = 'share') {
      const existing = members.get(mkey(channelId, userId));
      if (existing) {
        // Subscribing via the store marks an existing non-owner membership
        // as a store subscription (role is never downgraded/upgraded here).
        if (source === 'store' && existing.role !== 'owner') existing.source = 'store';
        return existing;
      }
      const row = { channelId, userId, role, source }; members.set(mkey(channelId, userId), row); return row;
    },
    async getMember(channelId, userId) { return members.get(mkey(channelId, userId)) || null; },
    async listMembers(channelId) {
      return [...members.values()].filter((m) => m.channelId === channelId)
        .map((m) => ({ ...m, source: m.source || 'share', email: users.get(m.userId)?.email || '', name: users.get(m.userId)?.name || '' }));
    },
    async setMemberRole(channelId, userId, role) { const m = members.get(mkey(channelId, userId)); if (m) m.role = role; return m || null; },
    async removeMember(channelId, userId) {
      members.delete(mkey(channelId, userId));
      for (const [k, r] of reminders) if (r.channelId === channelId && r.userId === userId) reminders.delete(k);
    },

    async createShow(s) {
      const row = {
        id: id(), createdAt: new Date(), sortOrder: 0, startTime: null, scheduleTime: null,
        durationSec: null, youtubeVideoId: '', youtubeUrl: '',
        sourceType: 'youtube', sourceUrl: '', posterUrl: '', mediaType: 'show',
        seasonNumber: null, episodeNumber: null, ...s,
      };
      row.youtubeVideoId = row.youtubeVideoId || '';
      row.youtubeUrl = row.youtubeUrl || '';
      row.sourceType = row.sourceType || 'youtube';
      row.sourceUrl = row.sourceUrl || '';
      row.posterUrl = row.posterUrl || '';
      row.mediaType = row.mediaType || 'show';
      row.seasonNumber = row.seasonNumber ?? null;
      row.episodeNumber = row.episodeNumber ?? null;
      shows.set(row.id, row); return row;
    },
    async getShow(sid) { return shows.get(sid) || null; },
    async listShows(channelId) {
      return [...shows.values()].filter((s) => s.channelId === channelId)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
    },
    async updateShow(sid, patch) { const s = shows.get(sid); if (!s) return null; return assignDefined(s, patch); },
    async deleteShow(sid) {
      shows.delete(sid);
      for (const [k, r] of reminders) if (r.showId === sid) reminders.delete(k);
    },
    async reorderShows(channelId, orderedIds) {
      orderedIds.forEach((sid, i) => { const s = shows.get(sid); if (s && s.channelId === channelId) s.sortOrder = i; });
      return this.listShows(channelId);
    },

    async createTv(t) { const row = { id: id(), pairingCode: code(6), ownerId: null, remoteLocked: false, createdAt: new Date(), ...t }; row.remoteLocked = !!row.remoteLocked; tvs.set(row.id, row); return row; },
    async getTv(tid) { return tvs.get(tid) || null; },
    async findTvByPairingCode(pc) { return [...tvs.values()].find((t) => t.pairingCode === pc) || null; },
    async updateTv(tid, patch) { const t = tvs.get(tid); if (!t) return null; return assignDefined(t, patch); },
    async listTvsForUser(uid) {
      return [...tvs.values()].filter((t) => t.ownerId === uid || remotePerms.has(`${t.id}:${uid}`));
    },
    async listAllTvs() { return [...tvs.values()]; },
    async addRemotePermission(tvId, userId) { remotePerms.add(`${tvId}:${userId}`); },
    async hasRemotePermission(tvId, userId) {
      const tv = tvs.get(tvId);
      return !!tv && (tv.ownerId === userId || remotePerms.has(`${tvId}:${userId}`));
    },
    async getPlayback(tvId) { return playback.get(tvId) || null; },
    async listAllPlayback() { return [...playback.values()]; },
    async setPlayback(tvId, patch) {
      const row = { tvId, ...PLAYBACK_DEFAULTS, ...(playback.get(tvId) || {}), ...patch, updatedAt: new Date() };
      playback.set(tvId, row); return row;
    },

    async createGuestSession(g) {
      const row = { id: id(), name: '', revoked: false, createdAt: new Date(), ...g };
      guests.set(row.id, row); return row;
    },
    async getGuestById(gid) { return guests.get(gid) || null; },
    async getGuestByCode(guestCode) { return [...guests.values()].find((g) => g.guestCode === guestCode) || null; },
    async listGuestsForTv(tvId) {
      return [...guests.values()].filter((g) => g.tvId === tvId)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    },
    async updateGuest(gid, patch) { const g = guests.get(gid); if (!g) return null; return assignDefined(g, patch); },
    async revokeGuest(gid) { const g = guests.get(gid); if (!g) return null; g.revoked = true; return g; },

    async createReminder(r) {
      const existing = [...reminders.values()].find((x) => x.userId === r.userId && x.showId === r.showId);
      if (existing) {
        existing.channelId = r.channelId;
        existing.minutesBefore = r.minutesBefore ?? 5;
        existing.notifiedAt = null;
        return existing;
      }
      const row = { id: id(), minutesBefore: 5, notifiedAt: null, createdAt: new Date(), ...r };
      reminders.set(row.id, row); return row;
    },
    async getReminder(rid) { return reminders.get(rid) || null; },
    async listReminders(userId) {
      return [...reminders.values()].filter((r) => r.userId === userId)
        .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    },
    async listAllReminders() { return [...reminders.values()]; },
    async updateReminder(rid, patch) { const r = reminders.get(rid); if (!r) return null; return assignDefined(r, patch); },
    async deleteReminder(rid) { return reminders.delete(rid); },
  };
}

/* ---------------- PostgreSQL implementation ---------------- */
// Auto-migration for databases created before these columns/tables existed
// (e.g. an existing Neon database) — safe to run on every boot, so no
// manual SQL is ever needed. Mirrored in neon-update.sql.
const MIGRATION_SQL = `
ALTER TABLE users ADD COLUMN IF NOT EXISTS theme TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN;
UPDATE users SET email_verified = true WHERE email_verified IS NULL;
ALTER TABLE users ALTER COLUMN email_verified SET DEFAULT false;
ALTER TABLE users ALTER COLUMN email_verified SET NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_token_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_expires_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_token_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_expires_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS screensaver_settings TEXT;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS channel_number INTEGER;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS logo_url TEXT NOT NULL DEFAULT '';
ALTER TABLE channels ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE channel_members ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'share';
ALTER TABLE shows ADD COLUMN IF NOT EXISTS schedule_time TEXT;
ALTER TABLE shows ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'youtube'
  CHECK (source_type IN ('youtube','mp4','webm','hls','embed'));
ALTER TABLE shows ADD COLUMN IF NOT EXISTS source_url TEXT NOT NULL DEFAULT '';
ALTER TABLE shows ADD COLUMN IF NOT EXISTS poster_url TEXT NOT NULL DEFAULT '';
ALTER TABLE shows ADD COLUMN IF NOT EXISTS media_type TEXT NOT NULL DEFAULT 'show'
  CHECK (media_type IN ('show','movie','episode'));
ALTER TABLE shows ADD COLUMN IF NOT EXISTS season_number INTEGER CHECK (season_number >= 0);
ALTER TABLE shows ADD COLUMN IF NOT EXISTS episode_number INTEGER CHECK (episode_number >= 0);
-- Non-YouTube shows store youtube_video_id = '' (column stays NOT NULL).
ALTER TABLE shows ALTER COLUMN youtube_video_id SET DEFAULT '';
ALTER TABLE tvs ADD COLUMN IF NOT EXISTS remote_locked BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS muted BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS previous_channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS quality TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS actual_quality TEXT;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS guide_on BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS last_actor_name TEXT;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS last_action TEXT;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS seek_to DOUBLE PRECISION;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS restart_at TIMESTAMPTZ;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS restart_override_show_id TEXT REFERENCES shows(id) ON DELETE SET NULL;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS restart_override_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS guest_sessions (
  id TEXT PRIMARY KEY,
  tv_id TEXT NOT NULL REFERENCES tvs(id) ON DELETE CASCADE,
  guest_code TEXT UNIQUE NOT NULL,
  pin_hash TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  expires_at TIMESTAMPTZ NOT NULL,
  revoked BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  show_id TEXT NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
  minutes_before INTEGER NOT NULL DEFAULT 5,
  notified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, show_id)
);`;

function pgStore(connectionString) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString });
  const q = (text, params) => pool.query(text, params).then((r) => r.rows);
  const one = async (text, params) => (await q(text, params))[0] || null;
  const user = (r) => r && ({
    id: r.id, email: r.email, name: r.name, passwordHash: r.password_hash, role: r.role,
    theme: parseTheme(r.theme), createdAt: r.created_at,
    avatarUrl: r.avatar_url || '', emailVerified: !!r.email_verified,
    tokenVersion: Number(r.token_version) || 0,
    verificationTokenHash: r.verification_token_hash || null,
    verificationExpiresAt: r.verification_expires_at || null,
    resetTokenHash: r.reset_token_hash || null,
    resetExpiresAt: r.reset_expires_at || null,
    screensaverSettings: parseJson(r.screensaver_settings),
  });
  const channel = (r) => r && ({
    id: r.id, ownerId: r.owner_id, name: r.name, description: r.description, shareCode: r.share_code,
    channelNumber: r.channel_number ?? null, logoUrl: r.logo_url || '', isPublic: !!r.is_public,
    createdAt: r.created_at,
    ...(r.my_role ? { myRole: r.my_role } : {}),
    ...(r.my_source ? { source: r.my_source, memberSource: r.my_source } : {}),
    ...(r.show_count !== undefined ? { showCount: Number(r.show_count) } : {}),
    ...(r.owner_name !== undefined ? { ownerName: r.owner_name || '' } : {}),
  });
  const show = (r) => r && ({
    id: r.id, channelId: r.channel_id, title: r.title,
    youtubeVideoId: r.youtube_video_id || '', youtubeUrl: r.youtube_url || '',
    sourceType: r.source_type || 'youtube', sourceUrl: r.source_url || '',
    posterUrl: r.poster_url || '', mediaType: r.media_type || 'show',
    seasonNumber: r.season_number ?? null, episodeNumber: r.episode_number ?? null,
    startTime: r.start_time, scheduleTime: r.schedule_time || null,
    durationSec: r.duration_sec, sortOrder: r.sort_order, createdAt: r.created_at,
  });
  const tv = (r) => r && ({ id: r.id, ownerId: r.owner_id, name: r.name, pairingCode: r.pairing_code, remoteLocked: !!r.remote_locked, createdAt: r.created_at });
  const play = (r) => r && ({
    tvId: r.tv_id, channelId: r.channel_id, showId: r.show_id, playing: r.playing, volume: r.volume,
    muted: !!r.muted, quality: r.quality || 'auto', actualQuality: r.actual_quality || null,
    guideOn: !!r.guide_on,
    lastActorName: r.last_actor_name || null, lastAction: r.last_action || null,
    previousChannelId: r.previous_channel_id || null, updatedBy: r.updated_by, updatedAt: r.updated_at,
    seekTo: r.seek_to ?? null, restartAt: r.restart_at || null,
    restartOverrideShowId: r.restart_override_show_id || null,
    restartOverrideAt: r.restart_override_at || null,
  });
  const guest = (r) => r && ({ id: r.id, tvId: r.tv_id, guestCode: r.guest_code, pinHash: r.pin_hash, name: r.name || '', expiresAt: r.expires_at, revoked: !!r.revoked, createdAt: r.created_at });
  const reminder = (r) => r && ({ id: r.id, userId: r.user_id, channelId: r.channel_id, showId: r.show_id, minutesBefore: r.minutes_before, notifiedAt: r.notified_at, createdAt: r.created_at });

  const store = {
    mode: 'postgres',
    async init() {
      const sql = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
      await pool.query(sql);
      await pool.query(MIGRATION_SQL);
    },
    async createUser(u) {
      return user(await one(`INSERT INTO users(id,email,name,password_hash,role,theme,avatar_url,email_verified,token_version,verification_token_hash,verification_expires_at,reset_token_hash,reset_expires_at,screensaver_settings)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        [id(), u.email, u.name || '', u.passwordHash, u.role || 'user',
          u.theme ? JSON.stringify(u.theme) : null, u.avatarUrl || '', !!u.emailVerified,
          Number(u.tokenVersion) || 0, u.verificationTokenHash || null, u.verificationExpiresAt || null,
          u.resetTokenHash || null, u.resetExpiresAt || null,
          u.screensaverSettings ? JSON.stringify(u.screensaverSettings) : null]));
    },
    async findUserByEmail(email) { return user(await one('SELECT * FROM users WHERE email=$1', [email])); },
    async findUserById(uid) { return user(await one('SELECT * FROM users WHERE id=$1', [uid])); },
    async findUserByVerificationHash(hash) {
      return user(await one('SELECT * FROM users WHERE verification_token_hash=$1', [hash]));
    },
    async findUserByResetHash(hash) {
      return user(await one('SELECT * FROM users WHERE reset_token_hash=$1', [hash]));
    },
    async updateUser(uid, patch) {
      const cur = await store.findUserById(uid); if (!cur) return null;
      const n = { ...cur };
      for (const [k, v] of Object.entries(patch || {})) if (v !== undefined) n[k] = v;
      return user(await one(`UPDATE users SET email=$2, name=$3, password_hash=$4, role=$5, theme=$6,
          avatar_url=$7, email_verified=$8, token_version=$9, verification_token_hash=$10,
          verification_expires_at=$11, reset_token_hash=$12, reset_expires_at=$13, screensaver_settings=$14
        WHERE id=$1 RETURNING *`,
        [uid, n.email, n.name || '', n.passwordHash, n.role || 'user',
          n.theme ? JSON.stringify(n.theme) : null, n.avatarUrl || '', !!n.emailVerified,
          Number(n.tokenVersion) || 0, n.verificationTokenHash || null, n.verificationExpiresAt || null,
          n.resetTokenHash || null, n.resetExpiresAt || null,
          n.screensaverSettings ? JSON.stringify(n.screensaverSettings) : null]));
    },
    async updateUserTheme(uid, theme) {
      return user(await one('UPDATE users SET theme=$2 WHERE id=$1 RETURNING *',
        [uid, theme ? JSON.stringify(theme) : null]));
    },
    async deleteUser(uid) {
      // Owned TVs deleted explicitly; owned channels/memberships/reminders
      // cascade from the users row (see schema FKs).
      await q('DELETE FROM tvs WHERE owner_id=$1', [uid]);
      const rows = await q('DELETE FROM users WHERE id=$1 RETURNING id', [uid]);
      return rows.length > 0;
    },

    async createChannel(c) {
      let number = c.channelNumber ?? null;
      if (number == null) {
        const owned = (await q('SELECT channel_number FROM channels WHERE owner_id=$1', [c.ownerId]))
          .map((r) => ({ channelNumber: r.channel_number }));
        number = nextChannelNumber(owned);
      }
      const row = channel(await one(
        'INSERT INTO channels(id,owner_id,name,description,share_code,channel_number,logo_url,is_public) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
        [id(), c.ownerId, c.name, c.description || '', code(8), number, c.logoUrl || '', !!c.isPublic]));
      await q("INSERT INTO channel_members(channel_id,user_id,role,source) VALUES($1,$2,'owner','owner')", [row.id, c.ownerId]);
      return row;
    },
    async getChannel(cid) { return channel(await one('SELECT * FROM channels WHERE id=$1', [cid])); },
    async findChannelByShareCode(sc) { return channel(await one('SELECT * FROM channels WHERE share_code=$1', [sc])); },
    async listChannelsForUser(uid) {
      const rows = (await q(`SELECT c.*, m.role AS my_role, m.source AS my_source FROM channels c
        JOIN channel_members m ON m.channel_id=c.id WHERE m.user_id=$1
        ORDER BY c.channel_number NULLS LAST, c.created_at`, [uid])).map(channel);
      return withDisplayNumbers(rows);
    },
    async listPublicChannels(query = '') {
      const needle = String(query || '').trim();
      const like = `%${needle.replace(/[%_\\]/g, '\\$&')}%`;
      return (await q(`SELECT c.*, u.name AS owner_name,
          (SELECT COUNT(*) FROM shows s WHERE s.channel_id=c.id) AS show_count
        FROM channels c JOIN users u ON u.id=c.owner_id
        WHERE c.is_public AND ($1='' OR c.name ILIKE $2 OR c.description ILIKE $2)
        ORDER BY c.created_at`, [needle, like])).map(channel);
    },
    async updateChannel(cid, patch) {
      const cur = await store.getChannel(cid); if (!cur) return null;
      const n = { ...cur };
      for (const [k, v] of Object.entries(patch || {})) if (v !== undefined) n[k] = v;
      return channel(await one(
        `UPDATE channels SET name=$2, description=$3, share_code=$4, channel_number=$5, logo_url=$6, is_public=$7
         WHERE id=$1 RETURNING *`,
        [cid, n.name, n.description || '', n.shareCode, n.channelNumber ?? null, n.logoUrl || '', !!n.isPublic]));
    },
    async deleteChannel(cid) { await q('DELETE FROM channels WHERE id=$1', [cid]); },
    async addMember(channelId, userId, role, source = 'share') {
      await q(`INSERT INTO channel_members(channel_id,user_id,role,source) VALUES($1,$2,$3,$4)
        ON CONFLICT (channel_id,user_id) DO UPDATE SET source =
          CASE WHEN EXCLUDED.source='store' AND channel_members.role <> 'owner'
               THEN 'store' ELSE channel_members.source END`,
        [channelId, userId, role, source]);
      return store.getMember(channelId, userId);
    },
    async getMember(channelId, userId) {
      const r = await one('SELECT * FROM channel_members WHERE channel_id=$1 AND user_id=$2', [channelId, userId]);
      return r && ({ channelId: r.channel_id, userId: r.user_id, role: r.role, source: r.source || 'share' });
    },
    async listMembers(channelId) {
      return (await q(`SELECT m.*, u.email, u.name FROM channel_members m JOIN users u ON u.id=m.user_id WHERE m.channel_id=$1`, [channelId]))
        .map((r) => ({ channelId: r.channel_id, userId: r.user_id, role: r.role, source: r.source || 'share', email: r.email, name: r.name }));
    },
    async setMemberRole(channelId, userId, role) {
      await q('UPDATE channel_members SET role=$3 WHERE channel_id=$1 AND user_id=$2', [channelId, userId, role]);
      return store.getMember(channelId, userId);
    },
    async removeMember(channelId, userId) {
      await q('DELETE FROM reminders WHERE channel_id=$1 AND user_id=$2', [channelId, userId]);
      await q('DELETE FROM channel_members WHERE channel_id=$1 AND user_id=$2', [channelId, userId]);
    },

    async createShow(s) {
      return show(await one(`INSERT INTO shows(id,channel_id,title,youtube_video_id,youtube_url,
          source_type,source_url,poster_url,media_type,season_number,episode_number,
          start_time,schedule_time,duration_sec,sort_order)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
        [id(), s.channelId, s.title, s.youtubeVideoId || '', s.youtubeUrl || '',
          s.sourceType || 'youtube', s.sourceUrl || '', s.posterUrl || '',
          s.mediaType || 'show', s.seasonNumber ?? null, s.episodeNumber ?? null,
          s.startTime || null, s.scheduleTime || null, s.durationSec ?? null, s.sortOrder || 0]));
    },
    async getShow(sid) { return show(await one('SELECT * FROM shows WHERE id=$1', [sid])); },
    async listShows(channelId) { return (await q('SELECT * FROM shows WHERE channel_id=$1 ORDER BY sort_order, created_at', [channelId])).map(show); },
    async updateShow(sid, patch) {
      const cur = await store.getShow(sid); if (!cur) return null;
      const n = { ...cur };
      for (const [k, v] of Object.entries(patch || {})) if (v !== undefined) n[k] = v;
      return show(await one(`UPDATE shows SET title=$2,youtube_video_id=$3,youtube_url=$4,
          source_type=$5,source_url=$6,poster_url=$7,media_type=$8,season_number=$9,episode_number=$10,
          start_time=$11,schedule_time=$12,duration_sec=$13,sort_order=$14
        WHERE id=$1 RETURNING *`,
        [sid, n.title, n.youtubeVideoId || '', n.youtubeUrl || '',
          n.sourceType || 'youtube', n.sourceUrl || '', n.posterUrl || '',
          n.mediaType || 'show', n.seasonNumber ?? null, n.episodeNumber ?? null,
          n.startTime || null, n.scheduleTime || null, n.durationSec ?? null, n.sortOrder || 0]));
    },
    async deleteShow(sid) { await q('DELETE FROM shows WHERE id=$1', [sid]); },
    async reorderShows(channelId, orderedIds) {
      for (let i = 0; i < orderedIds.length; i += 1) {
        await q('UPDATE shows SET sort_order=$3 WHERE id=$1 AND channel_id=$2', [orderedIds[i], channelId, i]);
      }
      return store.listShows(channelId);
    },

    async createTv(t) {
      return tv(await one('INSERT INTO tvs(id,owner_id,name,pairing_code,remote_locked) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [id(), t.ownerId || null, t.name || 'TV', code(6), !!t.remoteLocked]));
    },
    async getTv(tid) { return tv(await one('SELECT * FROM tvs WHERE id=$1', [tid])); },
    async findTvByPairingCode(pc) { return tv(await one('SELECT * FROM tvs WHERE pairing_code=$1', [pc])); },
    async updateTv(tid, patch) {
      const cur = await store.getTv(tid); if (!cur) return null;
      const n = { ...cur };
      for (const [k, v] of Object.entries(patch || {})) if (v !== undefined) n[k] = v;
      return tv(await one('UPDATE tvs SET owner_id=$2, name=$3, remote_locked=$4 WHERE id=$1 RETURNING *',
        [tid, n.ownerId || null, n.name, !!n.remoteLocked]));
    },
    async listTvsForUser(uid) {
      return (await q(`SELECT t.* FROM tvs t LEFT JOIN remote_permissions r ON r.tv_id=t.id
        WHERE t.owner_id=$1 OR r.user_id=$1`, [uid])).map(tv);
    },
    async listAllTvs() { return (await q('SELECT * FROM tvs')).map(tv); },
    async addRemotePermission(tvId, userId) {
      await q('INSERT INTO remote_permissions(tv_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [tvId, userId]);
    },
    async hasRemotePermission(tvId, userId) {
      return !!(await one(`SELECT 1 FROM tvs t LEFT JOIN remote_permissions r ON r.tv_id=t.id AND r.user_id=$2
        WHERE t.id=$1 AND (t.owner_id=$2 OR r.user_id IS NOT NULL)`, [tvId, userId]));
    },
    async getPlayback(tvId) { return play(await one('SELECT * FROM playback_state WHERE tv_id=$1', [tvId])); },
    async listAllPlayback() { return (await q('SELECT * FROM playback_state')).map(play); },
    async setPlayback(tvId, patch) {
      const cur = (await store.getPlayback(tvId)) || { ...PLAYBACK_DEFAULTS };
      const n = { ...cur, ...patch };
      return play(await one(`INSERT INTO playback_state(tv_id,channel_id,show_id,playing,volume,muted,quality,actual_quality,guide_on,last_actor_name,last_action,previous_channel_id,updated_by,seek_to,restart_at,restart_override_show_id,restart_override_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,now())
        ON CONFLICT (tv_id) DO UPDATE SET channel_id=$2,show_id=$3,playing=$4,volume=$5,muted=$6,quality=$7,actual_quality=$8,guide_on=$9,last_actor_name=$10,last_action=$11,previous_channel_id=$12,updated_by=$13,seek_to=$14,restart_at=$15,restart_override_show_id=$16,restart_override_at=$17,updated_at=now()
        RETURNING *`,
        [tvId, n.channelId, n.showId, n.playing, n.volume, !!n.muted, n.quality || 'auto',
          n.actualQuality || null, !!n.guideOn,
          n.lastActorName || null, n.lastAction || null, n.previousChannelId || null, n.updatedBy || null,
          n.seekTo ?? null, n.restartAt || null, n.restartOverrideShowId || null, n.restartOverrideAt || null]));
    },

    async createGuestSession(g) {
      return guest(await one(`INSERT INTO guest_sessions(id,tv_id,guest_code,pin_hash,name,expires_at,revoked)
        VALUES($1,$2,$3,$4,$5,$6,false) RETURNING *`,
        [id(), g.tvId, g.guestCode, g.pinHash, g.name || '', g.expiresAt]));
    },
    async getGuestById(gid) { return guest(await one('SELECT * FROM guest_sessions WHERE id=$1', [gid])); },
    async getGuestByCode(guestCode) { return guest(await one('SELECT * FROM guest_sessions WHERE guest_code=$1', [guestCode])); },
    async listGuestsForTv(tvId) {
      return (await q('SELECT * FROM guest_sessions WHERE tv_id=$1 ORDER BY created_at DESC', [tvId])).map(guest);
    },
    async updateGuest(gid, patch) {
      const cur = await store.getGuestById(gid); if (!cur) return null;
      const n = { ...cur };
      for (const [k, v] of Object.entries(patch || {})) if (v !== undefined) n[k] = v;
      return guest(await one('UPDATE guest_sessions SET name=$2, expires_at=$3, revoked=$4 WHERE id=$1 RETURNING *',
        [gid, n.name || '', n.expiresAt, !!n.revoked]));
    },
    async revokeGuest(gid) { return store.updateGuest(gid, { revoked: true }); },

    async createReminder(r) {
      return reminder(await one(`INSERT INTO reminders(id,user_id,channel_id,show_id,minutes_before)
        VALUES($1,$2,$3,$4,$5)
        ON CONFLICT (user_id, show_id) DO UPDATE
          SET channel_id=$3, minutes_before=$5, notified_at=NULL
        RETURNING *`,
        [id(), r.userId, r.channelId, r.showId, r.minutesBefore ?? 5]));
    },
    async getReminder(rid) { return reminder(await one('SELECT * FROM reminders WHERE id=$1', [rid])); },
    async listReminders(userId) {
      return (await q('SELECT * FROM reminders WHERE user_id=$1 ORDER BY created_at', [userId])).map(reminder);
    },
    async listAllReminders() { return (await q('SELECT * FROM reminders')).map(reminder); },
    async updateReminder(rid, patch) {
      const cur = await store.getReminder(rid); if (!cur) return null;
      const n = { ...cur };
      for (const [k, v] of Object.entries(patch || {})) if (v !== undefined) n[k] = v;
      return reminder(await one(
        'UPDATE reminders SET channel_id=$2, minutes_before=$3, notified_at=$4 WHERE id=$1 RETURNING *',
        [rid, n.channelId, n.minutesBefore ?? 5, n.notifiedAt || null]));
    },
    async deleteReminder(rid) {
      const rows = await q('DELETE FROM reminders WHERE id=$1 RETURNING id', [rid]);
      return rows.length > 0;
    },
  };
  return store;
}

function createStore() {
  return process.env.DATABASE_URL ? pgStore(process.env.DATABASE_URL) : memoryStore();
}

module.exports = { createStore, code };
