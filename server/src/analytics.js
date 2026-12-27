'use strict';
/**
 * Analytics aggregation (v6) — pure functions over event/user rows so the
 * same code serves the in-memory store, PostgreSQL (rows fetched bounded
 * by date) and unit tests.
 *
 * Event: { userId, channelId, showId, type, seconds, createdAt }
 *   type: play | heartbeat | store_add | share | channel_view
 *   seconds: watch seconds credited (heartbeats, capped at ingest).
 * Days are UTC calendar days (YYYY-MM-DD).
 */

const EVENT_TYPES = ['play', 'heartbeat', 'store_add', 'share', 'channel_view'];

const dayKey = (d) => {
  const date = d instanceof Date ? d : new Date(d);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

/** The last `days` UTC day keys, oldest first, ending today (per `now`). */
function lastDays(days, now = new Date()) {
  const out = [];
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (let i = days - 1; i >= 0; i -= 1) {
    out.push(new Date(end - i * 86400000).toISOString().slice(0, 10));
  }
  return out;
}

const clampDays = (days, fallback = 30) => {
  const n = Math.floor(Number(days));
  return Number.isFinite(n) && n > 0 ? Math.min(90, n) : fallback;
};

function emptyDay(day) {
  return { day, plays: 0, views: 0, watchSeconds: 0 };
}

function playsPerDay(events, days, now) {
  const byDay = new Map(lastDays(days, now).map((d) => [d, emptyDay(d)]));
  for (const e of events || []) {
    const row = byDay.get(dayKey(e.createdAt));
    if (!row) continue;
    if (e.type === 'play') row.plays += Math.max(1, Number(e.count) || 1);
    if (e.type === 'channel_view') row.views += Math.max(1, Number(e.count) || 1);
    row.watchSeconds += Number(e.seconds) || 0;
  }
  return [...byDay.values()];
}

function topBy(events, key, names, limit = 10) {
  const byId = new Map();
  for (const e of events || []) {
    const idValue = e[key];
    if (!idValue) continue;
    let row = byId.get(idValue);
    if (!row) {
      row = { [key]: idValue, name: names?.get(idValue) || '', plays: 0, views: 0, watchSeconds: 0 };
      byId.set(idValue, row);
    }
    if (e.type === 'play') row.plays += Math.max(1, Number(e.count) || 1);
    if (e.type === 'channel_view') row.views += Math.max(1, Number(e.count) || 1);
    row.watchSeconds += Number(e.seconds) || 0;
  }
  return [...byId.values()]
    .sort((a, b) => b.watchSeconds - a.watchSeconds || b.plays - a.plays || b.views - a.views)
    .slice(0, limit);
}

function activeUsers(events, sinceMs) {
  const seen = new Set();
  for (const e of events || []) {
    if (e.userId && new Date(e.createdAt).getTime() >= sinceMs) seen.add(e.userId);
  }
  return seen.size;
}

/**
 * Admin analytics over the last `days` days.
 * channels/shows: optional [{id, name|title}] used to label top lists.
 */
function aggregateAnalytics({ events = [], users = [], channels = [], shows = [], days = 30, now = new Date() } = {}) {
  const range = clampDays(days);
  const sinceMs = now.getTime() - range * 86400000;
  const inRange = (events || []).filter((e) => new Date(e.createdAt).getTime() >= sinceMs);
  const newUsersByDay = new Map(lastDays(range, now).map((d) => [d, { day: d, users: 0 }]));
  for (const u of users || []) {
    const row = newUsersByDay.get(dayKey(u.createdAt));
    if (row) row.users += 1;
  }
  const channelNames = new Map((channels || []).map((c) => [c.id, c.name || '']));
  const showNames = new Map((shows || []).map((s) => [s.id, s.title || '']));
  return {
    days: range,
    activeUsers7: activeUsers(events, now.getTime() - 7 * 86400000),
    activeUsers30: activeUsers(events, now.getTime() - 30 * 86400000),
    totalWatchSeconds: inRange.reduce((sum, e) => sum + (Number(e.seconds) || 0), 0),
    totalPlays: inRange.filter((e) => e.type === 'play').reduce((n, e) => n + Math.max(1, Number(e.count) || 1), 0),
    totalViews: inRange.filter((e) => e.type === 'channel_view').reduce((n, e) => n + Math.max(1, Number(e.count) || 1), 0),
    storeAdds: inRange.filter((e) => e.type === 'store_add').reduce((n, e) => n + Math.max(1, Number(e.count) || 1), 0),
    shares: inRange.filter((e) => e.type === 'share').reduce((n, e) => n + Math.max(1, Number(e.count) || 1), 0),
    playsPerDay: playsPerDay(inRange, range, now),
    newUsersPerDay: [...newUsersByDay.values()],
    topChannels: topBy(inRange, 'channelId', channelNames),
    topShows: topBy(inRange, 'showId', showNames)
      .map((r) => ({ ...r, title: r.name })),
  };
}

/** Per-channel stats for the channel owner/editor (last `days` days). */
function channelStats({ events = [], shows = [], subscribers = 0, days = 30, now = new Date() } = {}) {
  const range = clampDays(days);
  const sinceMs = now.getTime() - range * 86400000;
  const inRange = (events || []).filter((e) => new Date(e.createdAt).getTime() >= sinceMs);
  const showNames = new Map((shows || []).map((s) => [s.id, s.title || '']));
  return {
    days: range,
    views: inRange.filter((e) => e.type === 'channel_view').reduce((n, e) => n + Math.max(1, Number(e.count) || 1), 0),
    plays: inRange.filter((e) => e.type === 'play').reduce((n, e) => n + Math.max(1, Number(e.count) || 1), 0),
    watchSeconds: inRange.reduce((sum, e) => sum + (Number(e.seconds) || 0), 0),
    storeAdds: inRange.filter((e) => e.type === 'store_add').reduce((n, e) => n + Math.max(1, Number(e.count) || 1), 0),
    shares: inRange.filter((e) => e.type === 'share').reduce((n, e) => n + Math.max(1, Number(e.count) || 1), 0),
    subscribers,
    topShows: topBy(inRange, 'showId', showNames)
      .map((r) => ({ ...r, title: r.name })),
    playsPerDay: playsPerDay(inRange, range, now),
  };
}

module.exports = { EVENT_TYPES, aggregateAnalytics, channelStats, clampDays, dayKey, lastDays };
