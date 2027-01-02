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
const { saverEnabled, classifyDbError, tagDbError, dataUrlBytes } = require('./dbSaver');
const mediaStorage = require('./mediaStorage');
const { slowStats } = require('./v1146');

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
  channelId: null, showId: null, playing: true, volume: 50, muted: false, prevVolume: 50,
  quality: 'auto', actualQuality: null, guideOn: false, lastActorName: null, lastAction: null,
  previousChannelId: null, updatedBy: null,
  // restartShow: seekTo/restartAt tell the TV to seek to 0 once (keyed by
  // restartAt); restartOverride* stops the schedule tick switching away
  // from the restarted show until the next scheduled boundary.
  seekTo: null, restartAt: null, restartOverrideShowId: null, restartOverrideAt: null,
};

const DEFAULT_NOTIFICATION_PREFS = {
  master: true, newUploads: true, reminders: true, announcements: true,
  offers: true, aiAdds: true, channels: {},
};
// v10: master + per-type + per-channel notification controls. Legacy
// prefs migrate forward; channels maps channelId -> false (off).
const normalizePrefs = (input) => {
  const out = { ...DEFAULT_NOTIFICATION_PREFS, channels: {} };
  const src = parseJson(input);
  if (src && typeof src === 'object') {
    for (const k of ['master', 'newUploads', 'reminders', 'announcements', 'offers', 'aiAdds']) {
      if (src[k] !== undefined) out[k] = !!src[k];
    }
    if (src.channels && typeof src.channels === 'object') {
      for (const [cid, v] of Object.entries(src.channels).slice(0, 500)) {
        if (v === false) out.channels[String(cid).slice(0, 80)] = false;
      }
    }
  }
  return out;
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
    guests = new Map(), reminders = new Map(), ytFollows = new Map(),
    pushSubs = new Map(), analyticsEvents = new Map(), adminAudit = new Map(),
    announcements = new Map(), employeeInvites = new Map();
  // v8 advanced admin collections (generic JSON records, mirrored in PG).
  const V8_COLLECTIONS = ['staff_roles','staff_tasks','attendance_records','staff_messages',
    'staff_chat_channels','approvals','scheduled_announcements','banners','feature_flags',
    'alerts','search_logs','trusted_devices','global_settings',
    // v9: premium/promo/billing, leave, rota, onboarding, KB, meetings, files.
    'promo_codes','promo_redemptions','billing_invoices','leave_requests','holidays',
    'shift_rota','shift_swaps','onboarding_templates','onboarding_records','kb_articles',
    'meetings','staff_folders','staff_files',
    // v10: AI auto-fill rules/batches + uploader requests.
    'ai_autofill_rules','ai_batches','uploader_requests',
    // v10.1: link-check reports + title-fix undo batches.
    'ai_link_checks','ai_title_batches','ai_refresh_history',
    'cricket_matches','cricket_follows','takeovers','channel_trailers','ad_campaigns','ad_events',
    'remote_devices','remote_grants','remote_scenes','remote_audit','remote_requests','tv_remote_settings',
    'ai_employees','ai_tasks','ai_approvals','ai_activity','ai_team_state',
    // v11.4.1: R2 free-tier usage state (single row, id 'main').
    'r2_usage','video_uploads','bills','finance_entries','premium_packages',
    ];
  const v8 = Object.fromEntries(V8_COLLECTIONS.map((c) => [c, new Map()]));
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
        resetTokenHash: null, resetExpiresAt: null, screensaverSettings: null,
        banned: false, captionsEnabled: false, notificationPrefs: null,
        staffPermissions: null, staffPreset: null, staffSuspended: false, lastActiveAt: null,
        staffMeta: null, accessPinHash: null, adFreeUntil: null,
        totpSecret: null, totpEnabled: false, totpBackupHashes: [], googleSub: null, ...u,
      };
      row.banned = !!row.banned;
      row.captionsEnabled = !!row.captionsEnabled;
      row.notificationPrefs = normalizePrefs(row.notificationPrefs);
      row.staffPermissions = parseJson(row.staffPermissions);
      row.staffMeta = parseJson(row.staffMeta);
      row.staffSuspended = !!row.staffSuspended;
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
    async updateUser(uid, patch) {
      const u = users.get(uid); if (!u) return null;
      const p = { ...(patch || {}) };
      if (p.notificationPrefs !== undefined) p.notificationPrefs = normalizePrefs(p.notificationPrefs);
      if (p.banned !== undefined) p.banned = !!p.banned;
      if (p.captionsEnabled !== undefined) p.captionsEnabled = !!p.captionsEnabled;
      if (p.staffPermissions !== undefined) p.staffPermissions = parseJson(p.staffPermissions);
      if (p.staffMeta !== undefined) p.staffMeta = parseJson(p.staffMeta);
      if (p.staffSuspended !== undefined) p.staffSuspended = !!p.staffSuspended;
      return assignDefined(u, p);
    },
    async updateUserTheme(uid, theme) { const u = users.get(uid); if (!u) return null; u.theme = theme; return u; },
    async deleteUser(uid) {
      if (!users.has(uid)) return false;
      // Owned channels (and their shows/members/reminders) go with the user.
      for (const c of [...channels.values()].filter((x) => x.ownerId === uid)) {
        channels.delete(c.id);
        for (const [k, f] of ytFollows) if (f.channelId === c.id) ytFollows.delete(k);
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
      for (const [k, f] of ytFollows) if (f.ownerId === uid) ytFollows.delete(k);
      for (const [k, m] of members) if (m.userId === uid) members.delete(k);
      for (const [k, r] of reminders) if (r.userId === uid) reminders.delete(k);
      for (const k of [...remotePerms]) if (k.endsWith(`:${uid}`)) remotePerms.delete(k);
      for (const [k, sub] of pushSubs) if (sub.userId === uid) pushSubs.delete(k);
      for (const e of analyticsEvents.values()) if (e.userId === uid) e.userId = null;
      users.delete(uid);
      return true;
    },

    async createChannel(c) {
      const owned = [...channels.values()].filter((x) => x.ownerId === c.ownerId);
      const row = {
        id: id(), shareCode: code(8), createdAt: new Date(), description: '',
        channelNumber: c.channelNumber ?? nextChannelNumber(owned),
        logoUrl: c.logoUrl || '', isPublic: !!c.isPublic,
        category: '', programmingSettings: null, logoOverlay: null, ...c,
      };
      if (row.channelNumber == null) row.channelNumber = nextChannelNumber(owned);
      row.logoUrl = row.logoUrl || ''; row.isPublic = !!row.isPublic;
      row.category = row.category || '';
      row.programmingSettings = parseJson(row.programmingSettings);
      row.logoOverlay = parseJson(row.logoOverlay);
      row.featured = !!row.featured; row.hiddenFromStore = !!row.hiddenFromStore;
      row.premiumOnly = !!row.premiumOnly;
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
        .filter((c) => c.isPublic && !c.hiddenFromStore)
        .filter((c) => !needle || c.name.toLowerCase().includes(needle) || (c.description || '').toLowerCase().includes(needle))
        .sort((a, b) => (!!b.featured - !!a.featured) || new Date(a.createdAt) - new Date(b.createdAt))
        .map((c) => ({
          ...c,
          showCount: [...shows.values()].filter((s) => s.channelId === c.id).length,
          ownerName: users.get(c.ownerId)?.name || users.get(c.ownerId)?.email?.split('@')[0] || '',
        }));
    },
    async updateChannel(cid, patch) { const c = channels.get(cid); if (!c) return null; const p = { ...(patch || {}) }; if (p.logoOverlay !== undefined) p.logoOverlay = parseJson(p.logoOverlay); return assignDefined(c, p); },
    async deleteChannel(cid) {
      channels.delete(cid);
      for (const [k, f] of ytFollows) if (f.channelId === cid) ytFollows.delete(k);
      for (const [k, s] of shows) if (s.channelId === cid) shows.delete(k);
      for (const [k, m] of members) if (m.channelId === cid) members.delete(k);
      for (const [k, r] of reminders) if (r.channelId === cid) reminders.delete(k);
      for (const [k, e] of analyticsEvents) if (e.channelId === cid) analyticsEvents.delete(k);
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
        seasonNumber: null, episodeNumber: null, autoFollowId: null, autoAddedAt: null,
        category: '', description: '', subtitleUrl: '', subtitleLang: '', ...s,
      };
      row.youtubeVideoId = row.youtubeVideoId || '';
      row.youtubeUrl = row.youtubeUrl || '';
      row.sourceType = row.sourceType || 'youtube';
      row.sourceUrl = row.sourceUrl || '';
      row.posterUrl = row.posterUrl || '';
      row.mediaType = row.mediaType || 'show';
      row.seasonNumber = row.seasonNumber ?? null;
      row.episodeNumber = row.episodeNumber ?? null;
      row.autoFollowId = row.autoFollowId || null;
      row.autoAddedAt = row.autoAddedAt || null;
      row.category = row.category || '';
      row.description = row.description || '';
      row.subtitleUrl = row.subtitleUrl || '';
      row.subtitleLang = row.subtitleLang || '';
      shows.set(row.id, row); return row;
    },
    async getShow(sid) { return shows.get(sid) || null; },
    async listShows(channelId) {
      return [...shows.values()].filter((s) => s.channelId === channelId)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
    },
    // v11.4.5: batch variant — one pass for many channels (guide/EPG
    // used to query per channel, twice). Returns Map channelId -> shows
    // in the same order listShows would give each channel.
    async listShowsForChannels(channelIds) {
      const wanted = new Set((channelIds || []).filter(Boolean));
      const out = new Map([...wanted].map((cid) => [cid, []]));
      for (const show of shows.values()) {
        if (wanted.has(show.channelId)) out.get(show.channelId).push(show);
      }
      for (const list of out.values()) {
        list.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
      }
      return out;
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

    async createYoutubeFollow(f) {
      const row = {
        id: id(), createdAt: new Date(), enabled: true, position: 'end',
        includeLatest: 5, skipShorts: true, skipLive: true, skipPremieres: false,
        maxShows: null, notifications: true, youtubeTitle: '', youtubeThumbnail: '',
        uploadsPlaylistId: null, seenVideoIds: [], heldVideos: [],
        lastCheckedAt: null, lastAddedAt: null, lastAddedTitle: null,
        lastAddedVideoId: null, lastVideoPublishedAt: null, lastError: null, ...f,
      };
      row.enabled = !!row.enabled; row.skipShorts = !!row.skipShorts;
      row.skipLive = !!row.skipLive; row.skipPremieres = !!row.skipPremieres;
      row.notifications = !!row.notifications;
      row.seenVideoIds = Array.isArray(row.seenVideoIds) ? row.seenVideoIds : [];
      row.heldVideos = Array.isArray(row.heldVideos) ? row.heldVideos : [];
      ytFollows.set(row.id, row); return row;
    },
    async getYoutubeFollow(fid) { return ytFollows.get(fid) || null; },
    async listYoutubeFollowsForChannel(channelId) {
      return [...ytFollows.values()].filter((f) => f.channelId === channelId)
        .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    },
    async listAllYoutubeFollows() { return [...ytFollows.values()]; },
    async updateYoutubeFollow(fid, patch) {
      const f = ytFollows.get(fid); if (!f) return null; return assignDefined(f, patch);
    },
    async deleteYoutubeFollow(fid) { return ytFollows.delete(fid); },

    async createTv(t) { const row = { id: id(), pairingCode: code(6), ownerId: null, remoteLocked: false, createdAt: new Date(), ...t }; row.remoteLocked = !!row.remoteLocked; tvs.set(row.id, row); return row; },
    async getTv(tid) { return tvs.get(tid) || null; },
    async findTvByPairingCode(pc) { return [...tvs.values()].find((t) => t.pairingCode === pc) || null; },
    async updateTv(tid, patch) { const t = tvs.get(tid); if (!t) return null; return assignDefined(t, patch); },
    async listTvsForUser(uid) {
      return [...tvs.values()].filter((t) => t.ownerId === uid || remotePerms.has(`${t.id}:${uid}`));
    },
    async listAllTvs() { return [...tvs.values()]; },
    async addRemotePermission(tvId, userId) { remotePerms.add(`${tvId}:${userId}`); },
    async removeRemotePermission(tvId, userId) { remotePerms.delete(`${tvId}:${userId}`); },
    async hasRemotePermission(tvId, userId) {
      const tv = tvs.get(tvId);
      return !!tv && (tv.ownerId === userId || remotePerms.has(`${tvId}:${userId}`));
    },
    async getPlayback(tvId) { return playback.get(tvId) || null; },
    async listAllPlayback() { return [...playback.values()]; },
    async setPlayback(tvId, patch) {
      const row = { tvId, ...PLAYBACK_DEFAULTS, ...(playback.get(tvId) || {}), ...patch, updatedAt: new Date() };
      row.volume = Math.max(0, Math.min(100, Math.round(Number(row.volume) || 0)));
      row.prevVolume = Math.max(1, Math.min(100, Math.round(Number(row.prevVolume) || row.volume || 50)));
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

    /* ----- v6: admin lists, push, analytics, audit, announcements ----- */
    async listAllUsers(q = '', limit = 500) {
      const needle = String(q || '').trim().toLowerCase();
      return [...users.values()]
        .filter((u) => !needle || u.email.toLowerCase().includes(needle)
          || (u.name || '').toLowerCase().includes(needle))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, Math.max(1, Math.min(10000, limit)));
    },
    async adminCounts() {
      return {
        users: users.size, channels: channels.size, shows: shows.size,
        tvs: tvs.size,
        storeChannels: [...channels.values()].filter((c) => c.isPublic && !c.hiddenFromStore).length,
        follows: ytFollows.size, pushSubs: pushSubs.size,
      };
    },
    async listAllChannels(q = '') {
      const needle = String(q || '').trim().toLowerCase();
      return [...channels.values()]
        .filter((c) => !needle || c.name.toLowerCase().includes(needle)
          || (c.description || '').toLowerCase().includes(needle))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .map((c) => ({
          ...c,
          featured: !!c.featured, hiddenFromStore: !!c.hiddenFromStore,
          showCount: [...shows.values()].filter((x) => x.channelId === c.id).length,
          memberCount: [...members.values()].filter((m) => m.channelId === c.id).length,
          ownerName: users.get(c.ownerId)?.name || users.get(c.ownerId)?.email?.split('@')[0] || '',
          ownerEmail: users.get(c.ownerId)?.email || '',
        }));
    },
    async listAllShows() { return [...shows.values()]; },

    async upsertPushSubscription(userId, subscription) {
      const existing = [...pushSubs.values()].find((x) => x.endpoint === subscription.endpoint);
      if (existing) {
        existing.userId = userId;
        existing.keys = subscription.keys || {};
        return existing;
      }
      const row = {
        id: id(), userId, endpoint: subscription.endpoint,
        keys: subscription.keys || {}, createdAt: new Date(),
      };
      pushSubs.set(row.id, row); return row;
    },
    async deletePushSubscription(userId, endpoint) {
      let removed = false;
      for (const [k, sub] of pushSubs) {
        if (sub.userId === userId && sub.endpoint === endpoint) { pushSubs.delete(k); removed = true; }
      }
      return removed;
    },
    async deletePushSubscriptionByEndpoint(endpoint) {
      let removed = false;
      for (const [k, sub] of pushSubs) {
        if (sub.endpoint === endpoint) { pushSubs.delete(k); removed = true; }
      }
      return removed;
    },
    async listPushSubscriptionsForUsers(userIds) {
      const set = new Set(userIds || []);
      return [...pushSubs.values()].filter((x) => set.has(x.userId));
    },
    async listAllPushSubscriptions() { return [...pushSubs.values()]; },

    async createAnalyticsEvent(e) {
      const row = {
        id: id(), userId: e.userId || null, channelId: e.channelId || null,
        showId: e.showId || null, type: e.type, seconds: Number(e.seconds) || 0,
        createdAt: e.createdAt ? new Date(e.createdAt) : new Date(),
      };
      analyticsEvents.set(row.id, row); return row;
    },
    async listAnalyticsEvents({ since = null, channelId = null, limit = 50000 } = {}) {
      const sinceMs = since ? new Date(since).getTime() : null;
      return [...analyticsEvents.values()]
        .filter((e) => (sinceMs === null || new Date(e.createdAt).getTime() >= sinceMs)
          && (!channelId || e.channelId === channelId))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, Math.max(1, Math.min(50000, limit)));
    },

    async createAdminAudit(a) {
      const row = {
        id: id(), adminId: a.adminId || null, action: a.action,
        targetType: a.targetType || null, targetId: a.targetId || null,
        details: a.details || null, createdAt: new Date(),
      };
      adminAudit.set(row.id, row); return row;
    },
    async listAdminAudit(limit = 100) {
      return [...adminAudit.values()]
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, Math.max(1, Math.min(500, limit)));
    },

    async createAnnouncement(a) {
      const row = {
        id: id(), title: a.title, body: a.body || '', url: a.url || '/',
        createdBy: a.createdBy || null, createdAt: new Date(),
      };
      announcements.set(row.id, row); return row;
    },
    async listAnnouncements(limit = 20) {
      return [...announcements.values()]
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, Math.max(1, Math.min(100, limit)));
    },

    /* ----- v6.1: employee invites ----- */
    async upsertEmployeeInvite(inv) {
      const email = String(inv.email || '').trim().toLowerCase();
      const existing = [...employeeInvites.values()].find((x) => x.email === email);
      if (existing) {
        existing.permissions = parseJson(inv.permissions) || [];
        existing.preset = inv.preset || null;
        existing.invitedBy = inv.invitedBy || existing.invitedBy;
        existing.status = 'pending';
        return existing;
      }
      const row = {
        id: id(), email, permissions: parseJson(inv.permissions) || [],
        preset: inv.preset || null, invitedBy: inv.invitedBy || null,
        status: 'pending', createdAt: new Date(),
      };
      employeeInvites.set(row.id, row); return row;
    },
    async listEmployeeInvites() {
      return [...employeeInvites.values()]
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    },
    async findEmployeeInviteByEmail(email) {
      const e = String(email || '').trim().toLowerCase();
      return [...employeeInvites.values()].find((x) => x.email === e && x.status === 'pending') || null;
    },
    async deleteEmployeeInvite(inviteId) { return employeeInvites.delete(inviteId); },
    async deleteEmployeeInviteByEmail(email) {
      const e = String(email || '').trim().toLowerCase();
      let removed = false;
      for (const [k, v] of employeeInvites) if (v.email === e) { employeeInvites.delete(k); removed = true; }
      return removed;
    },

    /* ----- v8: generic admin collections ----- */
    async v8List(collection) {
      return [...(v8[collection]?.values() || [])]
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    },
    async v8Get(collection, rid) { return v8[collection]?.get(rid) || null; },
    async v8Create(collection, data) {
      const row = { id: id(), createdAt: new Date(), updatedAt: new Date(), ...(data || {}) };
      v8[collection].set(row.id, row); return row;
    },
    async v8Update(collection, rid, patch) {
      const row = v8[collection]?.get(rid); if (!row) return null;
      assignDefined(row, patch || {}); row.updatedAt = new Date(); return row;
    },
    async v8Delete(collection, rid) { return v8[collection]?.delete(rid) || false; },
    dbState() { return { state: 'ok', degraded: false, mode: 'memory', saver: saverEnabled(), queries: 0, lastQueryAt: null, lastError: null, degradedSince: null }; },
    async probe() { return true; },
    async storageReport() {
      const bytes = (v) => { try { return JSON.stringify(v)?.length || 0; } catch { return 0; } };
      const tables = [
        ['users', [...users.values()]], ['channels', [...channels.values()]],
        ['shows', [...shows.values()]], ['analytics_events', [...analyticsEvents.values()]],
        ['admin_audit', [...adminAudit.values()]], ['announcements', [...announcements.values()]],
        ...Object.entries(v8).map(([k, m]) => [k, [...m.values()]]),
      ].map(([name, rows]) => ({
        name, rows: rows.length, sizeBytes: rows.reduce((a, r) => a + bytes(r), 0),
        dataUrlBytes: rows.reduce((a, r) => a + [...JSON.stringify(r).matchAll(/data:[^"']+/g)]
          .reduce((x, m) => x + dataUrlBytes(m[0]), 0), 0),
      })).sort((a, b) => b.sizeBytes - a.sizeBytes);
      return { mode: 'memory', sizeBytes: tables.reduce((a, t) => a + t.sizeBytes, 0), tables };
    },
    async cleanupOld({ analyticsDays = 90, auditDays = 180, announcementDays = 90, chatAttachmentDays = 90 } = {}) {
      const cut = (d) => Date.now() - d * 86400000;
      const del = (map, days, field = 'createdAt') => {
        let n = 0;
        for (const [k, r] of map) if (new Date(r[field] || 0).getTime() < cut(days)) { map.delete(k); n += 1; }
        return n;
      };
      let chatAttachmentsStripped = 0;
      for (const m of v8.staff_messages.values()) {
        if (new Date(m.createdAt || 0).getTime() < cut(chatAttachmentDays)) {
          for (const k of Object.keys(m)) {
            if (typeof m[k] === 'string' && m[k].startsWith('data:') && m[k].length > 2048) {
              m[k] = ''; chatAttachmentsStripped += 1;
            }
          }
          if (Array.isArray(m.attachments)) {
            m.attachments = m.attachments.map((a) => {
              if (a && typeof a.url === 'string' && a.url.startsWith('data:')) {
                chatAttachmentsStripped += 1; return { ...a, url: '', expired: true };
              } return a;
            });
          }
        }
      }
      return {
        analyticsDeleted: del(analyticsEvents, analyticsDays),
        auditDeleted: del(adminAudit, auditDays),
        announcementsDeleted: del(announcements, announcementDays),
        searchLogsDeleted: del(v8.search_logs, 30),
        alertsDeleted: del(v8.alerts, 90),
        chatAttachmentsStripped,
      };
    },
    async dbStats() {
      return { mode: 'memory', tables: {
        users: users.size, channels: channels.size, shows: shows.size, tvs: tvs.size,
        ...Object.fromEntries(Object.entries(v8).map(([k, m]) => [k, m.size])),
      }, sizeBytes: null };
    },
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
);
ALTER TABLE shows ADD COLUMN IF NOT EXISTS auto_follow_id TEXT;
ALTER TABLE shows ADD COLUMN IF NOT EXISTS auto_added_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS youtube_follows (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  youtube_channel_id TEXT NOT NULL,
  youtube_title TEXT NOT NULL DEFAULT '',
  youtube_thumbnail TEXT NOT NULL DEFAULT '',
  uploads_playlist_id TEXT,
  enabled BOOLEAN NOT NULL DEFAULT true,
  position TEXT NOT NULL DEFAULT 'end' CHECK (position IN ('beginning','end')),
  include_latest INTEGER NOT NULL DEFAULT 5,
  skip_shorts BOOLEAN NOT NULL DEFAULT true,
  skip_live BOOLEAN NOT NULL DEFAULT true,
  skip_premieres BOOLEAN NOT NULL DEFAULT false,
  max_shows INTEGER CHECK (max_shows IS NULL OR max_shows > 0),
  notifications BOOLEAN NOT NULL DEFAULT true,
  seen_video_ids TEXT NOT NULL DEFAULT '[]',
  held_videos TEXT NOT NULL DEFAULT '[]',
  last_checked_at TIMESTAMPTZ,
  last_added_at TIMESTAMPTZ,
  last_added_title TEXT,
  last_added_video_id TEXT,
  last_video_published_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (channel_id, youtube_channel_id)
);
CREATE INDEX IF NOT EXISTS youtube_follows_channel_idx ON youtube_follows(channel_id);
CREATE INDEX IF NOT EXISTS shows_auto_follow_idx ON shows(auto_follow_id) WHERE auto_follow_id IS NOT NULL;
-- v6: push subscriptions, captions + notification prefs, banned users,
-- featured/hidden store channels, analytics, admin audit, announcements.
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS captions_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notification_prefs TEXT;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS featured BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS hidden_from_store BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT UNIQUE NOT NULL,
  keys TEXT NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions(user_id);
CREATE TABLE IF NOT EXISTS analytics_events (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  channel_id TEXT REFERENCES channels(id) ON DELETE CASCADE,
  show_id TEXT REFERENCES shows(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN ('play','heartbeat','store_add','share','channel_view')),
  seconds INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS analytics_events_created_idx ON analytics_events(created_at);
CREATE INDEX IF NOT EXISTS analytics_events_channel_idx ON analytics_events(channel_id, created_at);
CREATE TABLE IF NOT EXISTS admin_audit (
  id TEXT PRIMARY KEY,
  admin_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_audit_created_idx ON admin_audit(created_at DESC);
CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '/',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- v6.1: employees + per-feature permissions. Legacy 'admin' rows become
-- 'super_admin'; the role CHECK is widened for employee/super_admin.
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_permissions TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_preset TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_suspended BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_role_check') THEN
    ALTER TABLE users DROP CONSTRAINT users_role_check;
  END IF;
  ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('super_admin','admin','employee','user'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
UPDATE users SET role = 'super_admin' WHERE role = 'admin';
CREATE TABLE IF NOT EXISTS employee_invites (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  permissions TEXT NOT NULL DEFAULT '[]',
  preset TEXT,
  invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- v7: categories + 24/7 auto programming settings (JSON per channel).
ALTER TABLE channels ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT '';
ALTER TABLE channels ADD COLUMN IF NOT EXISTS programming_settings TEXT;
ALTER TABLE shows ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT '';
ALTER TABLE shows ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
-- v8 advanced admin: staff meta JSON on users + generic JSON-record
-- tables (id + data + timestamps) for roles/tasks/attendance/chat/
-- approvals/banners/flags/alerts/search logs/trusted devices.
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_meta TEXT;
-- v11.3: Studio/Advertise access PIN (bcrypt hash only).
ALTER TABLE users ADD COLUMN IF NOT EXISTS access_pin_hash TEXT;
CREATE TABLE IF NOT EXISTS staff_roles (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS staff_tasks (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS attendance_records (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS staff_messages (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS staff_chat_channels (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS scheduled_announcements (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS banners (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS feature_flags (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS alerts (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS search_logs (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS trusted_devices (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- v8.1: channel logo overlay (JSON per channel) + global user-side settings.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS logo_overlay TEXT;
CREATE TABLE IF NOT EXISTS global_settings (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- v9: premium-only channels + generic JSON tables for premium/promo/
-- billing, leave, rota, onboarding, knowledge base, meetings, files.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS premium_only BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS promo_codes (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS promo_redemptions (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS billing_invoices (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS leave_requests (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS holidays (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS shift_rota (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS shift_swaps (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS onboarding_templates (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS onboarding_records (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS kb_articles (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS meetings (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS staff_folders (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS staff_files (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- v10: exact volume memory + AI auto-fill / uploader request tables.
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS prev_volume INTEGER NOT NULL DEFAULT 50;
CREATE TABLE IF NOT EXISTS ai_autofill_rules (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ai_batches (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS uploader_requests (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- v10.1: per-show subtitle file/link + language, link-check reports,
-- title-fix undo batches.
ALTER TABLE shows ADD COLUMN IF NOT EXISTS subtitle_url TEXT NOT NULL DEFAULT '';
ALTER TABLE shows ADD COLUMN IF NOT EXISTS subtitle_lang TEXT NOT NULL DEFAULT '';
-- v10.2: aggregated analytics buckets carry their event count.
ALTER TABLE analytics_events ADD COLUMN IF NOT EXISTS event_count INTEGER NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS ai_link_checks (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ai_title_batches (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ai_refresh_history (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS cricket_matches (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS cricket_follows (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS takeovers (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS channel_trailers (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ad_campaigns (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ad_events (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- v10.10 advanced remote access generic tables.
CREATE TABLE IF NOT EXISTS remote_devices (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS remote_grants (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS remote_scenes (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS remote_audit (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS remote_requests (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS tv_remote_settings (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ai_employees (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ai_tasks (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ai_approvals (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ai_activity (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ai_team_state (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- v11.4.2: ad-free promo benefit expiry (auto-migrated, no manual SQL).
ALTER TABLE users ADD COLUMN IF NOT EXISTS ad_free_until TIMESTAMPTZ;
-- v11.4.1: R2 free-tier guard usage state (auto-migrated, no manual SQL).
CREATE TABLE IF NOT EXISTS premium_packages (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS bills (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS finance_entries (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS video_uploads (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS r2_usage (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- v11.4.6: admin TOTP 2FA + Google account link (auto-migrated).
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_backup_hashes TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub_idx ON users(google_sub) WHERE google_sub IS NOT NULL;
-- v11.4.5 performance indexes (idempotent; schema.sql already had some,
-- these guarantee them on the live DB too). channel_members PK is
-- (channel_id,user_id) so "my channels" needs the user-first index.
CREATE INDEX IF NOT EXISTS shows_channel_sort_idx ON shows(channel_id, sort_order, created_at);
CREATE INDEX IF NOT EXISTS channel_members_user_idx ON channel_members(user_id, channel_id);
CREATE INDEX IF NOT EXISTS channels_owner_idx ON channels(owner_id);
CREATE INDEX IF NOT EXISTS channels_public_store_idx ON channels(is_public, hidden_from_store) WHERE is_public;
CREATE INDEX IF NOT EXISTS reminders_user_channel_idx ON reminders(user_id, channel_id);
CREATE INDEX IF NOT EXISTS playback_channel_idx ON playback_state(channel_id) WHERE channel_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS users_email_lower_idx ON users(lower(email));`;

function pgStore(connectionString) {
  const { Pool } = require('pg');
  // v10.2 quota-saver pool: few connections, closed quickly when idle so
  // Neon compute can scale to zero after ~5 idle minutes instead of being
  // held awake by an open connection.
  const saver = saverEnabled();
  // v10.2 Aiven-ready: Aiven Free PostgreSQL requires SSL
  // (sslmode=require in the service URI) and has max_connections=20 with
  // no pooler, so keep our pool small. DATABASE_CA_CERT (optional, PEM
  // text) enables full verification with Aiven's CA; without it we still
  // encrypt but do not verify the chain. Works for Neon too.
  let connString = connectionString;
  let ssl;
  try {
    const u = new URL(connectionString);
    const wantsSsl = /require|verify/.test(u.searchParams.get('sslmode') || '')
      || /aivencloud\.com$/i.test(u.hostname)
      || !!process.env.DATABASE_CA_CERT;
    if (wantsSsl) {
      ssl = process.env.DATABASE_CA_CERT
        ? { ca: process.env.DATABASE_CA_CERT, rejectUnauthorized: true }
        : { rejectUnauthorized: false };
      u.searchParams.delete('sslmode'); // explicit ssl option wins, no alias warning
      connString = u.toString();
    }
  } catch { /* non-URL connection string: leave as-is */ }
  // v11.4.5: pool 3 serialised the guide's queries behind each other.
  // Aiven Free allows max_connections=20 and we run ONE backend
  // instance, so 6 is safe; DB_POOL_MAX overrides (clamped 1..15).
  // Idle connections still close fast so the DB can sleep (saver).
  const poolMax = (() => {
    const n = Number(process.env.DB_POOL_MAX);
    if (Number.isInteger(n) && n >= 1) return Math.min(15, n);
    return saver ? 6 : 8;
  })();
  const pool = new Pool({
    connectionString: connString,
    ...(ssl ? { ssl } : {}),
    max: poolMax,
    idleTimeoutMillis: saver ? 10000 : 30000,
    connectionTimeoutMillis: 8000,
    allowExitOnIdle: true,
  });
  const dbHealth = {
    state: 'unknown', degradedSince: null, lastError: null,
    queries: 0, lastQueryAt: null, lastOkAt: null,
  };
  // An idle-client error (Neon suspending compute) must never crash us.
  pool.on('error', (e) => {
    const kind = classifyDbError(e);
    if (kind) {
      dbHealth.state = kind;
      dbHealth.degradedSince = dbHealth.degradedSince || new Date().toISOString();
      dbHealth.lastError = e.message;
    }
    console.error('[db pool]', e.message);
  });
  const q = async (text, params) => {
    const started = process.hrtime.bigint();
    dbHealth.queries += 1;
    dbHealth.lastQueryAt = new Date().toISOString();
    try {
      const r = await pool.query(text, params);
      if (dbHealth.state !== 'ok') {
        dbHealth.state = 'ok'; dbHealth.degradedSince = null; dbHealth.lastError = null;
      }
      dbHealth.lastOkAt = new Date().toISOString();
      slowStats.noteQuery(text, Number(process.hrtime.bigint() - started) / 1e6);
      return r.rows;
    } catch (e) {
      slowStats.noteQuery(text, Number(process.hrtime.bigint() - started) / 1e6);
      const kind = classifyDbError(e);
      if (kind) {
        dbHealth.state = kind;
        dbHealth.degradedSince = dbHealth.degradedSince || new Date().toISOString();
        dbHealth.lastError = e.message;
      }
      throw tagDbError(e);
    }
  };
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
    banned: !!r.banned, captionsEnabled: !!r.captions_enabled,
    notificationPrefs: normalizePrefs(r.notification_prefs),
    staffPermissions: parseJson(r.staff_permissions),
    staffPreset: r.staff_preset || null,
    staffSuspended: !!r.staff_suspended,
    lastActiveAt: r.last_active_at || null,
    staffMeta: parseJson(r.staff_meta), accessPinHash: r.access_pin_hash || null,
    adFreeUntil: r.ad_free_until ? new Date(r.ad_free_until).toISOString() : null,
    totpSecret: r.totp_secret || null, totpEnabled: !!r.totp_enabled,
    totpBackupHashes: parseJson(r.totp_backup_hashes) || [], googleSub: r.google_sub || null,
  });
  const channel = (r) => r && ({
    id: r.id, ownerId: r.owner_id, name: r.name, description: r.description, shareCode: r.share_code,
    channelNumber: r.channel_number ?? null, logoUrl: r.logo_url || '', isPublic: !!r.is_public,
    category: r.category || '', programmingSettings: parseJson(r.programming_settings),
    logoOverlay: parseJson(r.logo_overlay),
    featured: !!r.featured, hiddenFromStore: !!r.hidden_from_store, premiumOnly: !!r.premium_only,
    createdAt: r.created_at,
    ...(r.my_role ? { myRole: r.my_role } : {}),
    ...(r.my_source ? { source: r.my_source, memberSource: r.my_source } : {}),
    ...(r.show_count !== undefined ? { showCount: Number(r.show_count) } : {}),
    ...(r.owner_name !== undefined ? { ownerName: r.owner_name || '' } : {}),
    ...(r.owner_email !== undefined ? { ownerEmail: r.owner_email || '' } : {}),
    ...(r.member_count !== undefined ? { memberCount: Number(r.member_count) } : {}),
  });
  const show = (r) => r && ({
    id: r.id, channelId: r.channel_id, title: r.title,
    youtubeVideoId: r.youtube_video_id || '', youtubeUrl: r.youtube_url || '',
    sourceType: r.source_type || 'youtube', sourceUrl: r.source_url || '',
    posterUrl: r.poster_url || '', mediaType: r.media_type || 'show',
    seasonNumber: r.season_number ?? null, episodeNumber: r.episode_number ?? null,
    autoFollowId: r.auto_follow_id || null, autoAddedAt: r.auto_added_at || null,
    category: r.category || '', description: r.description || '',
    subtitleUrl: r.subtitle_url || '', subtitleLang: r.subtitle_lang || '',
    startTime: r.start_time, scheduleTime: r.schedule_time || null,
    durationSec: r.duration_sec, sortOrder: r.sort_order, createdAt: r.created_at,
  });
  const tv = (r) => r && ({ id: r.id, ownerId: r.owner_id, name: r.name, pairingCode: r.pairing_code, remoteLocked: !!r.remote_locked, createdAt: r.created_at });
  const play = (r) => r && ({
    tvId: r.tv_id, channelId: r.channel_id, showId: r.show_id, playing: r.playing, volume: r.volume, prevVolume: r.prev_volume ?? r.volume ?? 50,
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
  const ytFollow = (r) => r && ({
    id: r.id, channelId: r.channel_id, ownerId: r.owner_id,
    youtubeChannelId: r.youtube_channel_id, youtubeTitle: r.youtube_title || '',
    youtubeThumbnail: r.youtube_thumbnail || '', uploadsPlaylistId: r.uploads_playlist_id || null,
    enabled: !!r.enabled, position: r.position || 'end',
    includeLatest: r.include_latest ?? 5, skipShorts: !!r.skip_shorts,
    skipLive: !!r.skip_live, skipPremieres: !!r.skip_premieres,
    maxShows: r.max_shows ?? null, notifications: !!r.notifications,
    seenVideoIds: parseJson(r.seen_video_ids) || [], heldVideos: parseJson(r.held_videos) || [],
    lastCheckedAt: r.last_checked_at || null, lastAddedAt: r.last_added_at || null,
    lastAddedTitle: r.last_added_title || null, lastAddedVideoId: r.last_added_video_id || null,
    lastVideoPublishedAt: r.last_video_published_at || null, lastError: r.last_error || null,
    createdAt: r.created_at,
  });

  const pushSub = (r) => r && ({
    id: r.id, userId: r.user_id, endpoint: r.endpoint,
    keys: parseJson(r.keys) || {}, createdAt: r.created_at,
  });
  const analyticsEvent = (r) => r && ({
    id: r.id, userId: r.user_id || null, channelId: r.channel_id || null,
    showId: r.show_id || null, type: r.type, seconds: Number(r.seconds) || 0,
    createdAt: r.created_at,
  });
  const auditRow = (r) => r && ({
    id: r.id, adminId: r.admin_id || null, action: r.action,
    targetType: r.target_type || null, targetId: r.target_id || null,
    details: parseJson(r.details) ?? r.details ?? null, createdAt: r.created_at,
  });
  const announcement = (r) => r && ({
    id: r.id, title: r.title, body: r.body || '', url: r.url || '/',
    createdBy: r.created_by || null, createdAt: r.created_at,
  });
  const employeeInvite = (r) => r && ({
    id: r.id, email: r.email, permissions: parseJson(r.permissions) || [],
    preset: r.preset || null, invitedBy: r.invited_by || null,
    status: r.status || 'pending', createdAt: r.created_at,
  });

  const V8_TABLES = {
    staff_roles: 'staff_roles', staff_tasks: 'staff_tasks',
    attendance_records: 'attendance_records', staff_messages: 'staff_messages',
    staff_chat_channels: 'staff_chat_channels', approvals: 'approvals',
    scheduled_announcements: 'scheduled_announcements', banners: 'banners',
    feature_flags: 'feature_flags', alerts: 'alerts', search_logs: 'search_logs',
    trusted_devices: 'trusted_devices', global_settings: 'global_settings',
    promo_codes: 'promo_codes', promo_redemptions: 'promo_redemptions',
    billing_invoices: 'billing_invoices', leave_requests: 'leave_requests',
    holidays: 'holidays', shift_rota: 'shift_rota', shift_swaps: 'shift_swaps',
    onboarding_templates: 'onboarding_templates', onboarding_records: 'onboarding_records',
    kb_articles: 'kb_articles', meetings: 'meetings',
    staff_folders: 'staff_folders', staff_files: 'staff_files',
    ai_autofill_rules: 'ai_autofill_rules', ai_batches: 'ai_batches',
    uploader_requests: 'uploader_requests',
    ai_link_checks: 'ai_link_checks', ai_title_batches: 'ai_title_batches', ai_refresh_history: 'ai_refresh_history',
    cricket_matches:'cricket_matches',cricket_follows:'cricket_follows',takeovers:'takeovers',channel_trailers:'channel_trailers',ad_campaigns:'ad_campaigns',ad_events:'ad_events',
    remote_devices:'remote_devices',remote_grants:'remote_grants',remote_scenes:'remote_scenes',remote_audit:'remote_audit',remote_requests:'remote_requests',tv_remote_settings:'tv_remote_settings',
    ai_employees:'ai_employees',ai_tasks:'ai_tasks',ai_approvals:'ai_approvals',ai_activity:'ai_activity',ai_team_state:'ai_team_state',r2_usage:'r2_usage',video_uploads:'video_uploads',bills:'bills',finance_entries:'finance_entries',premium_packages:'premium_packages',
  };
  const v8Row = (r) => r && ({
    ...(parseJson(r.data) || {}), id: r.id,
    createdAt: r.created_at, updatedAt: r.updated_at,
  });

  const store = {
    mode: 'postgres',
    async init() {
      const sql = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
      await q(sql);
      await q(MIGRATION_SQL);
      // v11.4.6 attack 09: one redemption per user per promo at DB level.
      // Best-effort: pre-existing duplicate rows would block the index;
      // the server-side promo mutex still serialises redemptions.
      await q(`CREATE UNIQUE INDEX IF NOT EXISTS promo_redemptions_once_idx
        ON promo_redemptions ((data::jsonb->>'promoId'), (data::jsonb->>'userId'))
        WHERE data::jsonb->>'promoId' IS NOT NULL`).catch((e) =>
        console.error('[promo index]', e.message));
    },
    dbState() {
      return {
        state: dbHealth.state,
        degraded: dbHealth.state === 'quota' || dbHealth.state === 'unreachable',
        mode: 'postgres', saver, poolMax, ssl: !!ssl,
        queries: dbHealth.queries, lastQueryAt: dbHealth.lastQueryAt,
        lastOkAt: dbHealth.lastOkAt, lastError: dbHealth.lastError,
        degradedSince: dbHealth.degradedSince,
      };
    },
    async probe() { await q('SELECT 1 AS ok'); return true; },
    async storageReport() {
      const names = ['users','channels','shows','tvs','analytics_events','admin_audit',
        'announcements', ...Object.values(V8_TABLES)];
      const tables = [];
      for (const name of names) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const row = await one(
            `SELECT COUNT(*)::int AS rows, pg_total_relation_size($1::regclass) AS size FROM ${name}`,
            [name]);
          tables.push({ name, rows: Number(row?.rows) || 0, sizeBytes: Number(row?.size) || 0 });
        } catch { tables.push({ name, rows: null, sizeBytes: null }); }
      }
      // Biggest data-URL carriers (egress + storage burners).
      const carriers = [
        ['channels.logo_url', `SELECT COALESCE(SUM(octet_length(logo_url)),0) AS n FROM channels WHERE logo_url LIKE 'data:%'`],
        ['channels.logo_overlay', `SELECT COALESCE(SUM(octet_length(logo_overlay)),0) AS n FROM channels WHERE logo_overlay LIKE '%data:%'`],
        ['users.avatar_url', `SELECT COALESCE(SUM(octet_length(avatar_url)),0) AS n FROM users WHERE avatar_url LIKE 'data:%'`],
        ['shows.poster_url', `SELECT COALESCE(SUM(octet_length(poster_url)),0) AS n FROM shows WHERE poster_url LIKE 'data:%'`],
        ['shows.source_url', `SELECT COALESCE(SUM(octet_length(source_url)),0) AS n FROM shows WHERE source_url LIKE 'data:%'`],
        ['staff_files.data', `SELECT COALESCE(SUM(octet_length(data)),0) AS n FROM staff_files WHERE data LIKE '%data:%'`],
        ['staff_messages.data', `SELECT COALESCE(SUM(octet_length(data)),0) AS n FROM staff_messages WHERE data LIKE '%data:%'`],
        ['banners.data', `SELECT COALESCE(SUM(octet_length(data)),0) AS n FROM banners WHERE data LIKE '%data:%'`],
      ];
      const dataUrlFields = [];
      for (const [field, sql] of carriers) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const row = await one(sql);
          dataUrlFields.push({ field, bytes: Number(row?.n) || 0 });
        } catch { dataUrlFields.push({ field, bytes: null }); }
      }
      let sizeBytes = null;
      try { sizeBytes = Number((await one('SELECT pg_database_size(current_database()) AS n'))?.n) || null; } catch { /* ignore */ }
      return {
        mode: 'postgres', sizeBytes,
        tables: tables.sort((a, b) => (b.sizeBytes || 0) - (a.sizeBytes || 0)),
        dataUrlFields: dataUrlFields.sort((a, b) => (b.bytes || 0) - (a.bytes || 0)),
      };
    },
    async cleanupOld({ analyticsDays = 90, auditDays = 180, announcementDays = 90, chatAttachmentDays = 90 } = {}) {
      const del = async (sql, days) => {
        /* v11.4.9: search_logs/alerts SQL has no $1 placeholder —
           passing a param made PG reject the whole cleanup job. */
        const rows = await q(sql, sql.includes('$1') ? [days] : []);
        return rows.length;
      };
      const analyticsDeleted = await del(
        `DELETE FROM analytics_events WHERE created_at < now() - ($1 || ' days')::interval RETURNING id`, analyticsDays);
      const auditDeleted = await del(
        `DELETE FROM admin_audit WHERE created_at < now() - ($1 || ' days')::interval RETURNING id`, auditDays);
      const announcementsDeleted = await del(
        `DELETE FROM announcements WHERE created_at < now() - ($1 || ' days')::interval RETURNING id`, announcementDays);
      const searchLogsDeleted = await del(
        `DELETE FROM search_logs WHERE created_at < now() - interval '30 days' RETURNING id`, 30);
      const alertsDeleted = await del(
        `DELETE FROM alerts WHERE created_at < now() - interval '90 days' RETURNING id`, 90);
      // Strip old chat attachment data-URLs, keep the message text.
      let chatAttachmentsStripped = 0;
      const old = await q(
        `SELECT id, data FROM staff_messages
          WHERE created_at < now() - ($1 || ' days')::interval AND data LIKE '%data:%' LIMIT 500`,
        [chatAttachmentDays]);
      for (const row of old) {
        const data = parseJson(row.data) || {};
        let changed = false;
        const scrub = (v) => {
          if (typeof v === 'string' && v.startsWith('data:') && v.length > 2048) {
            changed = true; chatAttachmentsStripped += 1; return '';
          }
          if (Array.isArray(v)) return v.map(scrub);
          if (v && typeof v === 'object') {
            return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x)]));
          }
          return v;
        };
        const next = scrub(data);
        if (changed) {
          // eslint-disable-next-line no-await-in-loop
          await q('UPDATE staff_messages SET data=$2, updated_at=now() WHERE id=$1',
            [row.id, JSON.stringify(next)]);
        }
      }
      return { analyticsDeleted, auditDeleted, announcementsDeleted,
        searchLogsDeleted, alertsDeleted, chatAttachmentsStripped };
    },
    async createUser(u) {
      return user(await one(`INSERT INTO users(id,email,name,password_hash,role,theme,avatar_url,email_verified,token_version,verification_token_hash,verification_expires_at,reset_token_hash,reset_expires_at,screensaver_settings,banned,captions_enabled,notification_prefs,staff_permissions,staff_preset,staff_suspended,last_active_at,staff_meta,access_pin_hash,ad_free_until,totp_secret,totp_enabled,totp_backup_hashes,google_sub)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28) RETURNING *`,
        [id(), u.email, u.name || '', u.passwordHash, u.role || 'user',
          u.theme ? JSON.stringify(u.theme) : null, u.avatarUrl || '', !!u.emailVerified,
          Number(u.tokenVersion) || 0, u.verificationTokenHash || null, u.verificationExpiresAt || null,
          u.resetTokenHash || null, u.resetExpiresAt || null,
          u.screensaverSettings ? JSON.stringify(u.screensaverSettings) : null,
          !!u.banned, !!u.captionsEnabled,
          u.notificationPrefs ? JSON.stringify(normalizePrefs(u.notificationPrefs)) : null,
          u.staffPermissions ? JSON.stringify(u.staffPermissions) : null,
          u.staffPreset || null, !!u.staffSuspended, u.lastActiveAt || null,
          u.staffMeta ? JSON.stringify(u.staffMeta) : null, u.accessPinHash || null, u.adFreeUntil || null,
          u.totpSecret || null, !!u.totpEnabled,
          u.totpBackupHashes ? JSON.stringify(u.totpBackupHashes) : null, u.googleSub || null]));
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
          verification_expires_at=$11, reset_token_hash=$12, reset_expires_at=$13, screensaver_settings=$14,
          banned=$15, captions_enabled=$16, notification_prefs=$17,
          staff_permissions=$18, staff_preset=$19, staff_suspended=$20, last_active_at=$21, staff_meta=$22, access_pin_hash=$23, ad_free_until=$24, totp_secret=$25, totp_enabled=$26, totp_backup_hashes=$27, google_sub=$28
        WHERE id=$1 RETURNING *`,
        [uid, n.email, n.name || '', n.passwordHash, n.role || 'user',
          n.theme ? JSON.stringify(n.theme) : null, n.avatarUrl || '', !!n.emailVerified,
          Number(n.tokenVersion) || 0, n.verificationTokenHash || null, n.verificationExpiresAt || null,
          n.resetTokenHash || null, n.resetExpiresAt || null,
          n.screensaverSettings ? JSON.stringify(n.screensaverSettings) : null,
          !!n.banned, !!n.captionsEnabled,
          n.notificationPrefs ? JSON.stringify(normalizePrefs(n.notificationPrefs)) : null,
          n.staffPermissions ? JSON.stringify(n.staffPermissions) : null,
          n.staffPreset || null, !!n.staffSuspended, n.lastActiveAt || null,
          n.staffMeta ? JSON.stringify(n.staffMeta) : null, n.accessPinHash || null, n.adFreeUntil || null,
          n.totpSecret || null, !!n.totpEnabled,
          n.totpBackupHashes ? JSON.stringify(n.totpBackupHashes) : null, n.googleSub || null]));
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
        'INSERT INTO channels(id,owner_id,name,description,share_code,channel_number,logo_url,is_public,featured,hidden_from_store,category,programming_settings,logo_overlay,premium_only) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *',
        [id(), c.ownerId, c.name, c.description || '', code(8), number, c.logoUrl || '', !!c.isPublic,
          !!c.featured, !!c.hiddenFromStore, c.category || '',
          c.programmingSettings ? JSON.stringify(c.programmingSettings) : null,
          c.logoOverlay ? JSON.stringify(c.logoOverlay) : null, !!c.premiumOnly]));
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
        WHERE c.is_public AND NOT c.hidden_from_store
          AND ($1='' OR c.name ILIKE $2 OR c.description ILIKE $2)
        ORDER BY c.featured DESC, c.created_at`, [needle, like])).map(channel);
    },
    async updateChannel(cid, patch) {
      const cur = await store.getChannel(cid); if (!cur) return null;
      const n = { ...cur };
      for (const [k, v] of Object.entries(patch || {})) if (v !== undefined) n[k] = v;
      return channel(await one(
        `UPDATE channels SET name=$2, description=$3, share_code=$4, channel_number=$5, logo_url=$6, is_public=$7,
           featured=$8, hidden_from_store=$9, category=$10, programming_settings=$11, logo_overlay=$12, premium_only=$13
         WHERE id=$1 RETURNING *`,
        [cid, n.name, n.description || '', n.shareCode, n.channelNumber ?? null, n.logoUrl || '', !!n.isPublic,
          !!n.featured, !!n.hiddenFromStore, n.category || '',
          n.programmingSettings ? JSON.stringify(n.programmingSettings) : null,
          n.logoOverlay ? JSON.stringify(n.logoOverlay) : null, !!n.premiumOnly]));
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
          start_time,schedule_time,duration_sec,sort_order,auto_follow_id,auto_added_at,category,description,subtitle_url,subtitle_lang)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
        [id(), s.channelId, s.title, s.youtubeVideoId || '', s.youtubeUrl || '',
          s.sourceType || 'youtube', s.sourceUrl || '', s.posterUrl || '',
          s.mediaType || 'show', s.seasonNumber ?? null, s.episodeNumber ?? null,
          s.startTime || null, s.scheduleTime || null, s.durationSec ?? null, s.sortOrder || 0,
          s.autoFollowId || null, s.autoAddedAt || null, s.category || '', s.description || '',
          s.subtitleUrl || '', s.subtitleLang || '']));
    },
    async getShow(sid) { return show(await one('SELECT * FROM shows WHERE id=$1', [sid])); },
    async listShows(channelId) { return (await q('SELECT * FROM shows WHERE channel_id=$1 ORDER BY sort_order, created_at', [channelId])).map(show); },
    // v11.4.5: ONE query for every channel's shows (was 2 queries per
    // channel per /api/epg load = 120+ cross-Atlantic round trips).
    async listShowsForChannels(channelIds) {
      const ids = [...new Set((channelIds || []).filter(Boolean))];
      const out = new Map(ids.map((cid) => [cid, []]));
      if (!ids.length) return out;
      const rows = await q(
        'SELECT * FROM shows WHERE channel_id = ANY($1) ORDER BY channel_id, sort_order, created_at',
        [ids]);
      for (const row of rows) {
        const mapped = show(row);
        if (out.has(mapped.channelId)) out.get(mapped.channelId).push(mapped);
      }
      return out;
    },
    async updateShow(sid, patch) {
      const cur = await store.getShow(sid); if (!cur) return null;
      const n = { ...cur };
      for (const [k, v] of Object.entries(patch || {})) if (v !== undefined) n[k] = v;
      return show(await one(`UPDATE shows SET title=$2,youtube_video_id=$3,youtube_url=$4,
          source_type=$5,source_url=$6,poster_url=$7,media_type=$8,season_number=$9,episode_number=$10,
          start_time=$11,schedule_time=$12,duration_sec=$13,sort_order=$14,
          auto_follow_id=$15,auto_added_at=$16,category=$17,description=$18,subtitle_url=$19,subtitle_lang=$20
        WHERE id=$1 RETURNING *`,
        [sid, n.title, n.youtubeVideoId || '', n.youtubeUrl || '',
          n.sourceType || 'youtube', n.sourceUrl || '', n.posterUrl || '',
          n.mediaType || 'show', n.seasonNumber ?? null, n.episodeNumber ?? null,
          n.startTime || null, n.scheduleTime || null, n.durationSec ?? null, n.sortOrder || 0,
          n.autoFollowId || null, n.autoAddedAt || null, n.category || '', n.description || '',
          n.subtitleUrl || '', n.subtitleLang || '']));
    },
    async deleteShow(sid) { await q('DELETE FROM shows WHERE id=$1', [sid]); },
    async reorderShows(channelId, orderedIds) {
      for (let i = 0; i < orderedIds.length; i += 1) {
        await q('UPDATE shows SET sort_order=$3 WHERE id=$1 AND channel_id=$2', [orderedIds[i], channelId, i]);
      }
      return store.listShows(channelId);
    },

    async createYoutubeFollow(f) {
      return ytFollow(await one(`INSERT INTO youtube_follows(id,channel_id,owner_id,
          youtube_channel_id,youtube_title,youtube_thumbnail,uploads_playlist_id,enabled,
          position,include_latest,skip_shorts,skip_live,skip_premieres,max_shows,notifications,
          seen_video_ids,held_videos,last_checked_at,last_added_at,last_added_title,
          last_added_video_id,last_video_published_at,last_error)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
        RETURNING *`,
        [id(), f.channelId, f.ownerId, f.youtubeChannelId, f.youtubeTitle || '',
          f.youtubeThumbnail || '', f.uploadsPlaylistId || null, f.enabled !== false,
          f.position || 'end', f.includeLatest ?? 5, f.skipShorts !== false,
          f.skipLive !== false, !!f.skipPremieres, f.maxShows ?? null,
          f.notifications !== false, JSON.stringify(f.seenVideoIds || []),
          JSON.stringify(f.heldVideos || []), f.lastCheckedAt || null, f.lastAddedAt || null,
          f.lastAddedTitle || null, f.lastAddedVideoId || null,
          f.lastVideoPublishedAt || null, f.lastError || null]));
    },
    async getYoutubeFollow(fid) {
      return ytFollow(await one('SELECT * FROM youtube_follows WHERE id=$1', [fid]));
    },
    async listYoutubeFollowsForChannel(channelId) {
      return (await q('SELECT * FROM youtube_follows WHERE channel_id=$1 ORDER BY created_at', [channelId])).map(ytFollow);
    },
    async listAllYoutubeFollows() {
      return (await q('SELECT * FROM youtube_follows ORDER BY created_at')).map(ytFollow);
    },
    async updateYoutubeFollow(fid, patch) {
      const cur = await store.getYoutubeFollow(fid); if (!cur) return null;
      const n = { ...cur };
      for (const [k, v] of Object.entries(patch || {})) if (v !== undefined) n[k] = v;
      return ytFollow(await one(`UPDATE youtube_follows SET youtube_title=$2,youtube_thumbnail=$3,
          uploads_playlist_id=$4,enabled=$5,position=$6,include_latest=$7,skip_shorts=$8,
          skip_live=$9,skip_premieres=$10,max_shows=$11,notifications=$12,seen_video_ids=$13,
          held_videos=$14,last_checked_at=$15,last_added_at=$16,last_added_title=$17,
          last_added_video_id=$18,last_video_published_at=$19,last_error=$20
        WHERE id=$1 RETURNING *`,
        [fid, n.youtubeTitle || '', n.youtubeThumbnail || '', n.uploadsPlaylistId || null,
          !!n.enabled, n.position || 'end', n.includeLatest ?? 5, !!n.skipShorts,
          !!n.skipLive, !!n.skipPremieres, n.maxShows ?? null, !!n.notifications,
          JSON.stringify(n.seenVideoIds || []), JSON.stringify(n.heldVideos || []),
          n.lastCheckedAt || null, n.lastAddedAt || null, n.lastAddedTitle || null,
          n.lastAddedVideoId || null, n.lastVideoPublishedAt || null, n.lastError || null]));
    },
    async deleteYoutubeFollow(fid) {
      const rows = await q('DELETE FROM youtube_follows WHERE id=$1 RETURNING id', [fid]);
      return rows.length > 0;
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
      return tv(await one('UPDATE tvs SET owner_id=$2, name=$3, remote_locked=$4, pairing_code=$5 WHERE id=$1 RETURNING *',
        [tid, n.ownerId || null, n.name, !!n.remoteLocked, n.pairingCode]));
    },
    async listTvsForUser(uid) {
      return (await q(`SELECT t.* FROM tvs t LEFT JOIN remote_permissions r ON r.tv_id=t.id
        WHERE t.owner_id=$1 OR r.user_id=$1`, [uid])).map(tv);
    },
    async listAllTvs() { return (await q('SELECT * FROM tvs')).map(tv); },
    async addRemotePermission(tvId, userId) {
      await q('INSERT INTO remote_permissions(tv_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [tvId, userId]);
    },
    async removeRemotePermission(tvId, userId) {
      await q('DELETE FROM remote_permissions WHERE tv_id=$1 AND user_id=$2', [tvId, userId]);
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
      return play(await one(`INSERT INTO playback_state(tv_id,channel_id,show_id,playing,volume,muted,quality,actual_quality,guide_on,last_actor_name,last_action,previous_channel_id,updated_by,seek_to,restart_at,restart_override_show_id,restart_override_at,prev_volume,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,now())
        ON CONFLICT (tv_id) DO UPDATE SET channel_id=$2,show_id=$3,playing=$4,volume=$5,muted=$6,quality=$7,actual_quality=$8,guide_on=$9,last_actor_name=$10,last_action=$11,previous_channel_id=$12,updated_by=$13,seek_to=$14,restart_at=$15,restart_override_show_id=$16,restart_override_at=$17,prev_volume=$18,updated_at=now()
        RETURNING *`,
        [tvId, n.channelId, n.showId, n.playing, n.volume, !!n.muted, n.quality || 'auto',
          n.actualQuality || null, !!n.guideOn,
          n.lastActorName || null, n.lastAction || null, n.previousChannelId || null, n.updatedBy || null,
          n.seekTo ?? null, n.restartAt || null, n.restartOverrideShowId || null, n.restartOverrideAt || null, n.prevVolume ?? n.volume ?? 50]));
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

    /* ----- v6: admin lists, push, analytics, audit, announcements ----- */
    async listAllUsers(query = '', limit = 500) {
      const needle = String(query || '').trim();
      const like = `%${needle.replace(/[%_\\]/g, '\\$&')}%`;
      return (await q(`SELECT * FROM users
        WHERE $1='' OR email ILIKE $2 OR name ILIKE $2
        ORDER BY created_at DESC LIMIT $3`,
        [needle, like, Math.max(1, Math.min(10000, limit))])).map(user);
    },
    async adminCounts() {
      const r = await one(`SELECT
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COUNT(*) FROM channels) AS channels,
        (SELECT COUNT(*) FROM shows) AS shows,
        (SELECT COUNT(*) FROM tvs) AS tvs,
        (SELECT COUNT(*) FROM channels WHERE is_public AND NOT hidden_from_store) AS store_channels,
        (SELECT COUNT(*) FROM youtube_follows) AS follows,
        (SELECT COUNT(*) FROM push_subscriptions) AS push_subs`);
      return {
        users: Number(r.users), channels: Number(r.channels), shows: Number(r.shows),
        tvs: Number(r.tvs), storeChannels: Number(r.store_channels),
        follows: Number(r.follows), pushSubs: Number(r.push_subs),
      };
    },
    async listAllChannels(query = '') {
      const needle = String(query || '').trim();
      const like = `%${needle.replace(/[%_\\]/g, '\\$&')}%`;
      return (await q(`SELECT c.*, u.name AS owner_name, u.email AS owner_email,
          (SELECT COUNT(*) FROM shows s WHERE s.channel_id=c.id) AS show_count,
          (SELECT COUNT(*) FROM channel_members m WHERE m.channel_id=c.id) AS member_count
        FROM channels c JOIN users u ON u.id=c.owner_id
        WHERE $1='' OR c.name ILIKE $2 OR c.description ILIKE $2
        ORDER BY c.created_at DESC LIMIT 500`, [needle, like])).map(channel);
    },
    async listAllShows() {
      return (await q('SELECT * FROM shows ORDER BY created_at LIMIT 5000')).map(show);
    },

    async upsertPushSubscription(userId, subscription) {
      return pushSub(await one(`INSERT INTO push_subscriptions(id,user_id,endpoint,keys)
        VALUES($1,$2,$3,$4)
        ON CONFLICT (endpoint) DO UPDATE SET user_id=$2, keys=$4
        RETURNING *`,
        [id(), userId, subscription.endpoint, JSON.stringify(subscription.keys || {})]));
    },
    async deletePushSubscription(userId, endpoint) {
      const rows = await q('DELETE FROM push_subscriptions WHERE user_id=$1 AND endpoint=$2 RETURNING id',
        [userId, endpoint]);
      return rows.length > 0;
    },
    async deletePushSubscriptionByEndpoint(endpoint) {
      const rows = await q('DELETE FROM push_subscriptions WHERE endpoint=$1 RETURNING id', [endpoint]);
      return rows.length > 0;
    },
    async listPushSubscriptionsForUsers(userIds) {
      if (!userIds?.length) return [];
      return (await q('SELECT * FROM push_subscriptions WHERE user_id = ANY($1)', [userIds])).map(pushSub);
    },
    async listAllPushSubscriptions() {
      return (await q('SELECT * FROM push_subscriptions')).map(pushSub);
    },

    async createAnalyticsEvent(e) {
      return analyticsEvent(await one(`INSERT INTO analytics_events(id,user_id,channel_id,show_id,type,seconds,created_at,event_count)
        VALUES($1,$2,$3,$4,$5,$6,COALESCE($7, now()),$8) RETURNING *`,
        [id(), e.userId || null, e.channelId || null, e.showId || null, e.type,
          Number(e.seconds) || 0, e.createdAt || null, Math.max(1, Number(e.count) || 1)]));
    },
    async listAnalyticsEvents({ since = null, channelId = null, limit = 50000 } = {}) {
      const capped = Math.max(1, Math.min(50000, limit));
      return (await q(`SELECT * FROM analytics_events
        WHERE ($1::timestamptz IS NULL OR created_at >= $1)
          AND ($2::text IS NULL OR channel_id = $2)
        ORDER BY created_at DESC LIMIT $3`, [since, channelId, capped])).map(analyticsEvent);
    },

    async createAdminAudit(a) {
      return auditRow(await one(`INSERT INTO admin_audit(id,admin_id,action,target_type,target_id,details)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
        [id(), a.adminId || null, a.action, a.targetType || null, a.targetId || null,
          a.details == null ? null : JSON.stringify(a.details)]));
    },
    async listAdminAudit(limit = 100) {
      return (await q('SELECT * FROM admin_audit ORDER BY created_at DESC LIMIT $1',
        [Math.max(1, Math.min(500, limit))])).map(auditRow);
    },

    async createAnnouncement(a) {
      return announcement(await one(`INSERT INTO announcements(id,title,body,url,created_by)
        VALUES($1,$2,$3,$4,$5) RETURNING *`,
        [id(), a.title, a.body || '', a.url || '/', a.createdBy || null]));
    },
    async listAnnouncements(limit = 20) {
      return (await q('SELECT * FROM announcements ORDER BY created_at DESC LIMIT $1',
        [Math.max(1, Math.min(100, limit))])).map(announcement);
    },

    /* ----- v6.1: employee invites ----- */
    async upsertEmployeeInvite(inv) {
      const email = String(inv.email || '').trim().toLowerCase();
      return employeeInvite(await one(
        `INSERT INTO employee_invites(id,email,permissions,preset,invited_by,status)
         VALUES($1,$2,$3,$4,$5,'pending')
         ON CONFLICT (email) DO UPDATE SET permissions=EXCLUDED.permissions,
           preset=EXCLUDED.preset, invited_by=EXCLUDED.invited_by, status='pending'
         RETURNING *`,
        [id(), email, JSON.stringify(parseJson(inv.permissions) || []),
          inv.preset || null, inv.invitedBy || null]));
    },
    async listEmployeeInvites() {
      return (await q('SELECT * FROM employee_invites ORDER BY created_at DESC')).map(employeeInvite);
    },
    async findEmployeeInviteByEmail(email) {
      return employeeInvite(await one(
        "SELECT * FROM employee_invites WHERE email=$1 AND status='pending'",
        [String(email || '').trim().toLowerCase()]));
    },
    async deleteEmployeeInvite(inviteId) {
      const rows = await q('DELETE FROM employee_invites WHERE id=$1 RETURNING id', [inviteId]);
      return rows.length > 0;
    },
    async deleteEmployeeInviteByEmail(email) {
      const rows = await q('DELETE FROM employee_invites WHERE email=$1 RETURNING id',
        [String(email || '').trim().toLowerCase()]);
      return rows.length > 0;
    },
    /* ----- v8: generic admin collections (JSON records) ----- */
    async v8List(collection) {
      const table = V8_TABLES[collection]; if (!table) return [];
      const rows = await q(`SELECT * FROM ${table} ORDER BY created_at DESC LIMIT 5000`);
      return rows.map(v8Row);
    },
    async v8Get(collection, rid) {
      const table = V8_TABLES[collection]; if (!table) return null;
      return v8Row(await one(`SELECT * FROM ${table} WHERE id=$1`, [rid]));
    },
    async v8Create(collection, data) {
      const table = V8_TABLES[collection];
      const rowId = (data && data.id) || id();
      const { id: _omit, createdAt: _c, updatedAt: _u, ...rest } = data || {};
      return v8Row(await one(
        `INSERT INTO ${table}(id,data) VALUES($1,$2) RETURNING *`,
        [rowId, JSON.stringify(rest)]));
    },
    async v8Update(collection, rid, patch) {
      const cur = await store.v8Get(collection, rid); if (!cur) return null;
      const { id: _i, createdAt, updatedAt: _u, ...rest } = { ...cur, ...(patch || {}) };
      const table = V8_TABLES[collection];
      return v8Row(await one(
        `UPDATE ${table} SET data=$2, updated_at=now() WHERE id=$1 RETURNING *`,
        [rid, JSON.stringify(rest)]));
    },
    async v8Delete(collection, rid) {
      const table = V8_TABLES[collection]; if (!table) return false;
      const rows = await q(`DELETE FROM ${table} WHERE id=$1 RETURNING id`, [rid]);
      return rows.length > 0;
    },
    async dbStats() {
      const tables = {};
      for (const t of ['users','channels','shows','tvs', ...Object.values(V8_TABLES)]) {
        try { tables[t] = Number((await one(`SELECT COUNT(*)::int AS n FROM ${t}`))?.n) || 0; }
        catch { tables[t] = null; }
      }
      let sizeBytes = null;
      try { sizeBytes = Number((await one('SELECT pg_database_size(current_database()) AS n'))?.n) || null; } catch { /* ignore */ }
      return { mode: 'postgres', tables, sizeBytes };
    },
  };
  return store;
}


/* v10.3: when MEDIA_S3_* is configured, every mutating store call first
 * offloads big data-URL media to S3/R2 and stores only the link. One
 * choke point covers channels, shows, avatars, banners, chat, files and
 * logo overlays in both memory and Postgres modes. Unconfigured = no-op. */
const OFFLOAD_METHODS = {
  createUser: 'avatars', updateUser: 'avatars',
  createChannel: 'channels', updateChannel: 'channels',
  createShow: 'shows', updateShow: 'shows',
  v8Create: 'staff', v8Update: 'staff',
  createAnnouncement: 'announcements',
};
function withMediaOffload(store) {
  if (!mediaStorage.configured()) return store;
  for (const [method, folder] of Object.entries(OFFLOAD_METHODS)) {
    const original = store[method];
    if (typeof original !== 'function') continue;
    store[method] = async (...args) => {
      // v11.4.1: usage-state writes never carry images; skip the walk
      // (also avoids any recursion via the usage hook).
      if ((method === 'v8Create' || method === 'v8Update') && args[0] === 'r2_usage') {
        return original.apply(store, args);
      }
      const next = [];
      for (const arg of args) {
        next.push(arg && typeof arg === 'object' ? await mediaStorage.offloadDeep(arg, folder) : arg);
      }
      return original.apply(store, next);
    };
  }
  return store;
}

function createStore() {
  return withMediaOffload(process.env.DATABASE_URL ? pgStore(process.env.DATABASE_URL) : memoryStore());
}

module.exports = { createStore, code, memoryStore, normalizePrefs, DEFAULT_NOTIFICATION_PREFS };
