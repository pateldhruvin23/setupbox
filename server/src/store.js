'use strict';
/**
 * Data layer with two implementations behind one interface:
 *  - DATABASE_URL set  -> PostgreSQL (source of truth, survives restarts)
 *  - DATABASE_URL empty -> in-memory Maps (demo mode, resets on restart)
 *
 * Realtime note: the DB stores the current state; Socket.IO pushes changes
 * to TVs/phones instantly. Clients never poll the DB.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const id = () => crypto.randomUUID();
const code = (len = 6) =>
  Array.from({ length: len }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[crypto.randomInt(32)]).join('');

/* ---------------- in-memory implementation ---------------- */
function memoryStore() {
  const users = new Map(), channels = new Map(), shows = new Map(),
    tvs = new Map(), members = new Map(), playback = new Map(), remotePerms = new Set();
  const mkey = (c, u) => `${c}:${u}`;
  return {
    mode: 'memory',
    async init() {},
    async createUser(u) { const row = { id: id(), createdAt: new Date(), ...u }; users.set(row.id, row); return row; },
    async findUserByEmail(email) { return [...users.values()].find((u) => u.email === email) || null; },
    async findUserById(uid) { return users.get(uid) || null; },

    async createChannel(c) {
      const row = { id: id(), shareCode: code(8), createdAt: new Date(), ...c };
      channels.set(row.id, row);
      members.set(mkey(row.id, row.ownerId), { channelId: row.id, userId: row.ownerId, role: 'owner' });
      return row;
    },
    async getChannel(cid) { return channels.get(cid) || null; },
    async findChannelByShareCode(sc) { return [...channels.values()].find((c) => c.shareCode === sc) || null; },
    async listChannelsForUser(uid) {
      const ids = [...members.values()].filter((m) => m.userId === uid).map((m) => m.channelId);
      return ids.map((cid) => channels.get(cid)).filter(Boolean)
        .map((c) => ({ ...c, myRole: members.get(mkey(c.id, uid)).role }));
    },
    async updateChannel(cid, patch) { const c = channels.get(cid); if (!c) return null; Object.assign(c, patch); return c; },
    async deleteChannel(cid) {
      channels.delete(cid);
      for (const [k, s] of shows) if (s.channelId === cid) shows.delete(k);
      for (const [k, m] of members) if (m.channelId === cid) members.delete(k);
    },
    async addMember(channelId, userId, role) {
      const existing = members.get(mkey(channelId, userId));
      if (existing) return existing;
      const row = { channelId, userId, role }; members.set(mkey(channelId, userId), row); return row;
    },
    async getMember(channelId, userId) { return members.get(mkey(channelId, userId)) || null; },
    async listMembers(channelId) {
      return [...members.values()].filter((m) => m.channelId === channelId)
        .map((m) => ({ ...m, email: users.get(m.userId)?.email || '', name: users.get(m.userId)?.name || '' }));
    },
    async setMemberRole(channelId, userId, role) { const m = members.get(mkey(channelId, userId)); if (m) m.role = role; return m || null; },
    async removeMember(channelId, userId) { members.delete(mkey(channelId, userId)); },

    async createShow(s) { const row = { id: id(), createdAt: new Date(), sortOrder: 0, ...s }; shows.set(row.id, row); return row; },
    async getShow(sid) { return shows.get(sid) || null; },
    async listShows(channelId) {
      return [...shows.values()].filter((s) => s.channelId === channelId)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
    },
    async updateShow(sid, patch) { const s = shows.get(sid); if (!s) return null; Object.assign(s, patch); return s; },
    async deleteShow(sid) { shows.delete(sid); },

    async createTv(t) { const row = { id: id(), pairingCode: code(6), ownerId: null, createdAt: new Date(), ...t }; tvs.set(row.id, row); return row; },
    async getTv(tid) { return tvs.get(tid) || null; },
    async findTvByPairingCode(pc) { return [...tvs.values()].find((t) => t.pairingCode === pc) || null; },
    async updateTv(tid, patch) { const t = tvs.get(tid); if (!t) return null; Object.assign(t, patch); return t; },
    async listTvsForUser(uid) {
      return [...tvs.values()].filter((t) => t.ownerId === uid || remotePerms.has(`${t.id}:${uid}`));
    },
    async addRemotePermission(tvId, userId) { remotePerms.add(`${tvId}:${userId}`); },
    async hasRemotePermission(tvId, userId) {
      const tv = tvs.get(tvId);
      return !!tv && (tv.ownerId === userId || remotePerms.has(`${tvId}:${userId}`));
    },
    async getPlayback(tvId) { return playback.get(tvId) || null; },
    async setPlayback(tvId, patch) {
      const row = { tvId, channelId: null, showId: null, playing: true, volume: 50, muted: false, previousChannelId: null, ...(playback.get(tvId) || {}), ...patch, updatedAt: new Date() };
      playback.set(tvId, row); return row;
    },
  };
}

/* ---------------- PostgreSQL implementation ---------------- */
function pgStore(connectionString) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString });
  const q = (text, params) => pool.query(text, params).then((r) => r.rows);
  const one = async (text, params) => (await q(text, params))[0] || null;
  const user = (r) => r && ({ id: r.id, email: r.email, name: r.name, passwordHash: r.password_hash, role: r.role, createdAt: r.created_at });
  const channel = (r) => r && ({ id: r.id, ownerId: r.owner_id, name: r.name, description: r.description, shareCode: r.share_code, createdAt: r.created_at, ...(r.my_role ? { myRole: r.my_role } : {}) });
  const show = (r) => r && ({ id: r.id, channelId: r.channel_id, title: r.title, youtubeVideoId: r.youtube_video_id, youtubeUrl: r.youtube_url, startTime: r.start_time, durationSec: r.duration_sec, sortOrder: r.sort_order, createdAt: r.created_at });
  const tv = (r) => r && ({ id: r.id, ownerId: r.owner_id, name: r.name, pairingCode: r.pairing_code, createdAt: r.created_at });
  const play = (r) => r && ({ tvId: r.tv_id, channelId: r.channel_id, showId: r.show_id, playing: r.playing, volume: r.volume, muted: !!r.muted, previousChannelId: r.previous_channel_id || null, updatedBy: r.updated_by, updatedAt: r.updated_at });

  return {
    mode: 'postgres',
    async init() {
      const sql = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
      await pool.query(sql);
      // Auto-migration for databases created before these columns existed
      // (e.g. an existing Neon database) — safe to run on every boot.
      await pool.query(`ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS muted BOOLEAN NOT NULL DEFAULT false;
        ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS previous_channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL;`);
    },
    async createUser(u) {
      return user(await one('INSERT INTO users(id,email,name,password_hash,role) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [id(), u.email, u.name || '', u.passwordHash, u.role || 'user']));
    },
    async findUserByEmail(email) { return user(await one('SELECT * FROM users WHERE email=$1', [email])); },
    async findUserById(uid) { return user(await one('SELECT * FROM users WHERE id=$1', [uid])); },

    async createChannel(c) {
      const row = channel(await one('INSERT INTO channels(id,owner_id,name,description,share_code) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [id(), c.ownerId, c.name, c.description || '', code(8)]));
      await q("INSERT INTO channel_members(channel_id,user_id,role) VALUES($1,$2,'owner')", [row.id, c.ownerId]);
      return row;
    },
    async getChannel(cid) { return channel(await one('SELECT * FROM channels WHERE id=$1', [cid])); },
    async findChannelByShareCode(sc) { return channel(await one('SELECT * FROM channels WHERE share_code=$1', [sc])); },
    async listChannelsForUser(uid) {
      return (await q(`SELECT c.*, m.role AS my_role FROM channels c
        JOIN channel_members m ON m.channel_id=c.id WHERE m.user_id=$1 ORDER BY c.created_at`, [uid])).map(channel);
    },
    async updateChannel(cid, patch) {
      return channel(await one('UPDATE channels SET name=COALESCE($2,name), description=COALESCE($3,description), share_code=COALESCE($4,share_code) WHERE id=$1 RETURNING *',
        [cid, patch.name ?? null, patch.description ?? null, patch.shareCode ?? null]));
    },
    async deleteChannel(cid) { await q('DELETE FROM channels WHERE id=$1', [cid]); },
    async addMember(channelId, userId, role) {
      await q('INSERT INTO channel_members(channel_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [channelId, userId, role]);
      return this.getMember(channelId, userId);
    },
    async getMember(channelId, userId) {
      const r = await one('SELECT * FROM channel_members WHERE channel_id=$1 AND user_id=$2', [channelId, userId]);
      return r && ({ channelId: r.channel_id, userId: r.user_id, role: r.role });
    },
    async listMembers(channelId) {
      return (await q(`SELECT m.*, u.email, u.name FROM channel_members m JOIN users u ON u.id=m.user_id WHERE m.channel_id=$1`, [channelId]))
        .map((r) => ({ channelId: r.channel_id, userId: r.user_id, role: r.role, email: r.email, name: r.name }));
    },
    async setMemberRole(channelId, userId, role) {
      await q('UPDATE channel_members SET role=$3 WHERE channel_id=$1 AND user_id=$2', [channelId, userId, role]);
      return this.getMember(channelId, userId);
    },
    async removeMember(channelId, userId) { await q('DELETE FROM channel_members WHERE channel_id=$1 AND user_id=$2', [channelId, userId]); },

    async createShow(s) {
      return show(await one(`INSERT INTO shows(id,channel_id,title,youtube_video_id,youtube_url,start_time,duration_sec,sort_order)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [id(), s.channelId, s.title, s.youtubeVideoId, s.youtubeUrl || '', s.startTime || null, s.durationSec ?? null, s.sortOrder || 0]));
    },
    async getShow(sid) { return show(await one('SELECT * FROM shows WHERE id=$1', [sid])); },
    async listShows(channelId) { return (await q('SELECT * FROM shows WHERE channel_id=$1 ORDER BY sort_order, created_at', [channelId])).map(show); },
    async updateShow(sid, patch) {
      const cur = await this.getShow(sid); if (!cur) return null;
      const n = { ...cur, ...patch };
      return show(await one(`UPDATE shows SET title=$2,youtube_video_id=$3,youtube_url=$4,start_time=$5,duration_sec=$6,sort_order=$7 WHERE id=$1 RETURNING *`,
        [sid, n.title, n.youtubeVideoId, n.youtubeUrl || '', n.startTime || null, n.durationSec ?? null, n.sortOrder || 0]));
    },
    async deleteShow(sid) { await q('DELETE FROM shows WHERE id=$1', [sid]); },

    async createTv(t) {
      return tv(await one('INSERT INTO tvs(id,owner_id,name,pairing_code) VALUES($1,$2,$3,$4) RETURNING *',
        [id(), t.ownerId || null, t.name || 'TV', code(6)]));
    },
    async getTv(tid) { return tv(await one('SELECT * FROM tvs WHERE id=$1', [tid])); },
    async findTvByPairingCode(pc) { return tv(await one('SELECT * FROM tvs WHERE pairing_code=$1', [pc])); },
    async updateTv(tid, patch) {
      return tv(await one('UPDATE tvs SET owner_id=COALESCE($2,owner_id), name=COALESCE($3,name) WHERE id=$1 RETURNING *',
        [tid, patch.ownerId ?? null, patch.name ?? null]));
    },
    async listTvsForUser(uid) {
      return (await q(`SELECT t.* FROM tvs t LEFT JOIN remote_permissions r ON r.tv_id=t.id
        WHERE t.owner_id=$1 OR r.user_id=$1`, [uid])).map(tv);
    },
    async addRemotePermission(tvId, userId) {
      await q('INSERT INTO remote_permissions(tv_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [tvId, userId]);
    },
    async hasRemotePermission(tvId, userId) {
      return !!(await one(`SELECT 1 FROM tvs t LEFT JOIN remote_permissions r ON r.tv_id=t.id AND r.user_id=$2
        WHERE t.id=$1 AND (t.owner_id=$2 OR r.user_id IS NOT NULL)`, [tvId, userId]));
    },
    async getPlayback(tvId) { return play(await one('SELECT * FROM playback_state WHERE tv_id=$1', [tvId])); },
    async setPlayback(tvId, patch) {
      const cur = (await this.getPlayback(tvId)) || { channelId: null, showId: null, playing: true, volume: 50, muted: false, previousChannelId: null };
      const n = { ...cur, ...patch };
      return play(await one(`INSERT INTO playback_state(tv_id,channel_id,show_id,playing,volume,muted,previous_channel_id,updated_by,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,now())
        ON CONFLICT (tv_id) DO UPDATE SET channel_id=$2,show_id=$3,playing=$4,volume=$5,muted=$6,previous_channel_id=$7,updated_by=$8,updated_at=now()
        RETURNING *`, [tvId, n.channelId, n.showId, n.playing, n.volume, !!n.muted, n.previousChannelId || null, n.updatedBy || null]));
    },
  };
}

function createStore() {
  return process.env.DATABASE_URL ? pgStore(process.env.DATABASE_URL) : memoryStore();
}

module.exports = { createStore, code };
