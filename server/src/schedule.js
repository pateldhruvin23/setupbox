'use strict';
/**
 * Daily-repeating programme schedule (pure functions, unit-testable).
 *
 * Two modes per channel:
 *  - "scheduled": at least one show has scheduleTime "HH:MM". Those shows
 *    start at that local time every day. "Now" is the latest start <= now
 *    (or the last show of yesterday if none has started today yet).
 *  - "rotation": no scheduleTime anywhere. Shows loop in sortOrder from
 *    local midnight, each lasting durationSec (default 1800s).
 *
 * computeSchedule(shows, nowDate) ->
 *   { mode,
 *     now:      { show, startsAt, endsAt, progress, offsetSec } | null,
 *     next:     { show, startsAt, endsAt } | null,
 *     upcoming: [ { show, startsAt, endsAt }, ... up to 6, starting with next ] }
 * Times are ISO strings. Empty shows -> nulls / [].
 */

const tz = require('./timezone');

const DEFAULT_DURATION_SEC = 1800;

// v8.0.2: ONE source of truth. When a channel is passed, the guide
// engine (guide.js) is authoritative for EVERY mode (24/7 auto,
// manually scheduled, rotation) — the same programmes the EPG shows
// as ON NOW are what TV/phone/remote play, at the same offset.
// (Before, only auto channels used the guide engine; scheduled and
// rotation playback used this file's separate maths, with different
// duration defaults and server-local midnight, so guide and playback
// diverged.) Required lazily to avoid a require cycle.
function autoSummary(channel, shows, now) {
  if (!channel) return null;
  const { scheduleSummary } = require('./guide');
  return scheduleSummary(channel, shows, now);
}
function autoOccurrences(channel, shows, now) {
  if (!channel) return null;
  try {
    const { guideProgrammes } = require('./guide');
    const from = new Date(now.getTime() - 24 * 3600 * 1000);
    const to = new Date(now.getTime() + 48 * 3600 * 1000);
    return guideProgrammes(channel, shows, from, to, now).map((p) => ({
      show: p.show, start: new Date(p.startsAt), end: new Date(p.endsAt),
    }));
  } catch { return null; }
}

function parseScheduleTime(value) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

const durationOf = (show) => {
  const d = Number(show?.durationSec);
  return Number.isFinite(d) && d > 0 ? d : null;
};

const bySortOrder = (a, b) =>
  (a.sortOrder || 0) - (b.sortOrder || 0) ||
  new Date(a.createdAt || 0) - new Date(b.createdAt || 0);

/**
 * All occurrences around `now`, sorted by start, as
 * { show, start: Date, end: Date }. Covers yesterday through enough
 * future occurrences for next/upcoming/reminder lookups.
 */
function occurrences(shows, now) {
  const list = (shows || []).filter(Boolean);
  if (!list.length) return { mode: 'rotation', occ: [] };

  const scheduled = list
    .map((show) => ({ show, minutes: parseScheduleTime(show.scheduleTime) }))
    .filter((x) => x.minutes !== null)
    .sort((a, b) => a.minutes - b.minutes || bySortOrder(a.show, b.show));

  let occ = [];
  let mode;
  if (scheduled.length) {
    mode = 'scheduled';
    // Yesterday .. +10 days max; stop once we have 10 future occurrences.
    for (let day = -1; day <= 10; day += 1) {
      for (const { show, minutes } of scheduled) {
        const start = tz.wallTimeOnDay(tz.addDays(now, day), minutes);
        occ.push({ show, start });
      }
      if (occ.filter((o) => o.start > now).length >= 10) break;
    }
  } else {
    mode = 'rotation';
    const ordered = [...list].sort(bySortOrder);
    const durations = ordered.map((s) => durationOf(s) || DEFAULT_DURATION_SEC);
    const totalSec = durations.reduce((a, b) => a + b, 0);
    const midnight = tz.startOfDay(now);
    const elapsedSec = (now - midnight) / 1000;
    // Cycle index containing now (can be >0 when the loop is short).
    let cycle = Math.floor(elapsedSec / totalSec);
    // Start one cycle back so "now" is always present, then keep adding
    // cycles until there are at least 10 future occurrences.
    for (cycle -= 1; ; cycle += 1) {
      let offset = cycle * totalSec;
      ordered.forEach((show, i) => {
        occ.push({ show, start: new Date(midnight.getTime() + offset * 1000) });
        offset += durations[i];
      });
      if (occ.filter((o) => o.start > now).length >= 10) break;
    }
  }

  occ.sort((a, b) => a.start - b.start);
  // endsAt = start + duration, capped at the next start if that is sooner.
  // With no duration: until the next start, else the 30-minute default.
  occ.forEach((o, i) => {
    const nextStart = occ[i + 1]?.start;
    const untilNextSec = nextStart ? (nextStart - o.start) / 1000 : null;
    let dur = durationOf(o.show) || untilNextSec || DEFAULT_DURATION_SEC;
    if (untilNextSec !== null) dur = Math.min(dur, untilNextSec);
    o.end = new Date(o.start.getTime() + Math.max(0, dur) * 1000);
  });
  return { mode, occ };
}

const entry = (o) => (o ? { show: o.show, startsAt: o.start.toISOString(), endsAt: o.end.toISOString() } : null);

function computeSchedule(shows, nowDate = new Date(), channel = null) {
  const now = nowDate instanceof Date ? nowDate : new Date(nowDate);
  const auto = autoSummary(channel, shows, now);
  if (auto) return auto;
  const { mode, occ } = occurrences(shows, now);
  if (!occ.length) return { mode, now: null, next: null, upcoming: [] };

  let idx = -1;
  occ.forEach((o, i) => { if (o.start <= now) idx = i; });
  const current = idx >= 0 ? occ[idx] : null;
  const upcomingOcc = occ.slice(idx + 1, idx + 7); // up to 6, first one is "next"

  let nowEntry = null;
  if (current) {
    const spanMs = current.end - current.start;
    nowEntry = {
      ...entry(current),
      progress: spanMs > 0 ? Math.min(1, Math.max(0, (now - current.start) / spanMs)) : 0,
      offsetSec: Math.max(0, Math.floor((now - current.start) / 1000)),
    };
  }
  return {
    mode,
    now: nowEntry,
    next: entry(upcomingOcc[0] || null),
    upcoming: upcomingOcc.map(entry),
  };
}

/**
 * When does this show (next) start? If it is on right now, its current
 * start; otherwise its next future start. ISO string or null.
 */
function nextStartForShow(shows, showId, nowDate = new Date(), channel = null) {
  const now = nowDate instanceof Date ? nowDate : new Date(nowDate);
  const schedule = computeSchedule(shows, now, channel);
  if (schedule.now?.show?.id === showId) return schedule.now.startsAt;
  const occ = autoOccurrences(channel, shows, now) || occurrences(shows, now).occ;
  const future = occ.find((o) => o.show.id === showId && o.start > now);
  return future ? future.start.toISOString() : null;
}

/**
 * Reminder logic for one reminder against its channel's shows.
 * Returns { due, startsAt, shouldReset }:
 *  - startsAt: the relevant occurrence (just started <5min ago, or next).
 *  - due: not yet notified and now is within [start - minutesBefore, start + 5min).
 *  - shouldReset: it was notified for an earlier day's occurrence, so the
 *    caller should clear notifiedAt (daily reset) and re-evaluate.
 */
function reminderDue(reminder, shows, nowDate = new Date(), channel = null) {
  const now = nowDate instanceof Date ? nowDate : new Date(nowDate);
  const occ = autoOccurrences(channel, shows, now) || occurrences(shows, now).occ;
  const candidate = occ.find(
    (o) => o.show.id === reminder.showId && o.start.getTime() + 5 * 60 * 1000 > now.getTime(),
  );
  if (!candidate) return { due: false, startsAt: null, shouldReset: false };

  const startsAt = candidate.start.toISOString();
  const notifiedAt = reminder.notifiedAt ? new Date(reminder.notifiedAt) : null;
  const shouldReset = !!notifiedAt && candidate.start.getTime() > notifiedAt.getTime() + 12 * 60 * 60 * 1000;
  if (notifiedAt && !shouldReset) return { due: false, startsAt, shouldReset: false };

  const minutesBefore = Number(reminder.minutesBefore) || 5;
  const due = now.getTime() >= candidate.start.getTime() - minutesBefore * 60 * 1000
    && now.getTime() < candidate.start.getTime() + 5 * 60 * 1000;
  return { due, startsAt, shouldReset };
}

/**
 * The single live-broadcast answer every screen uses: which programme
 * is on `channel` at `now`, and how far into it the broadcast is.
 * Guide ON NOW, TV join, mobile join, mini-player and remote
 * now-playing all derive from this (via computeSchedule/guide).
 */
function liveBroadcast(channel, shows, nowDate = new Date()) {
  const now = nowDate instanceof Date ? nowDate : new Date(nowDate);
  const schedule = computeSchedule(shows, now, channel);
  const cur = schedule.now || null;
  return {
    mode: schedule.mode,
    serverNow: now.toISOString(),
    timeZone: tz.TIME_ZONE,
    programme: cur ? {
      programmeId: cur.programmeId || null,
      showId: cur.show?.id || cur.showId || null,
      startsAt: cur.startsAt,
      endsAt: cur.endsAt,
      offsetSec: cur.offsetSec ?? Math.max(0, Math.floor((now - new Date(cur.startsAt)) / 1000)),
      progress: cur.progress ?? 0,
      source: cur.source || schedule.mode,
    } : null,
    next: schedule.next ? {
      showId: schedule.next.show?.id || schedule.next.showId || null,
      startsAt: schedule.next.startsAt,
      endsAt: schedule.next.endsAt,
    } : null,
    schedule,
  };
}

module.exports = { computeSchedule, nextStartForShow, reminderDue, parseScheduleTime, DEFAULT_DURATION_SEC, occurrences, liveBroadcast };
