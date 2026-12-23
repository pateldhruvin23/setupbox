'use strict';
/**
 * v7 — unified guide data for every channel type:
 *  - 24/7 auto-programmed channels (programming.js)
 *  - manually scheduled channels (daily scheduleTime shows)
 *  - rotation channels (shows loop in order from midnight)
 * Produces annotated programmes (live/past/upcoming + catch-up state)
 * for any date range, so the guide, catch-up and voice assistant all
 * read from one source of truth.
 */
const {
  settingsOf, programmesForRange, annotateProgramme, categoryOf,
  estimatedDuration, isNewShow, parseTime, startOfDay, addDays,
} = require('./programming');
const tz = require('./timezone');

const bySortOrder = (a, b) =>
  (a.sortOrder || 0) - (b.sortOrder || 0)
  || new Date(a.createdAt || 0) - new Date(b.createdAt || 0)
  || String(a.id).localeCompare(String(b.id));

function makeProgramme(channel, show, start, end, source) {
  const dayStart = startOfDay(start);
  const { estimated } = estimatedDuration(show);
  return {
    id: `${channel?.id || 'channel'}:${start.toISOString()}:${show.id}`,
    channelId: channel?.id || show.channelId || null,
    showId: show.id,
    show,
    startsAt: start.toISOString(),
    endsAt: end.toISOString(),
    durationSec: Math.max(0, Math.round((end - start) / 1000)),
    source,
    category: categoryOf(show, channel),
    isNew: isNewShow(show, dayStart),
    isPremiere: isNewShow(show, dayStart),
    durationEstimated: estimated,
  };
}

/** Legacy (non-auto) programmes for one day. */
function legacyDayProgrammes(channel, shows, date) {
  const list = (shows || []).filter(Boolean);
  if (!list.length) return [];
  const dayStart = startOfDay(date);
  const dayEnd = addDays(dayStart, 1);
  const scheduled = list
    .map((show) => ({ show, minutes: parseTime(show.scheduleTime || show.schedule_time) }))
    .filter((x) => x.minutes !== null)
    .sort((a, b) => a.minutes - b.minutes || bySortOrder(a.show, b.show));

  if (scheduled.length) {
    return scheduled.map(({ show, minutes }, i) => {
      const start = tz.wallTimeOnDay(dayStart, minutes);
      const nextStart = i + 1 < scheduled.length
        ? tz.wallTimeOnDay(dayStart, scheduled[i + 1].minutes)
        : null;
      const { sec } = estimatedDuration(show);
      let end = new Date(start.getTime() + sec * 1000);
      if (nextStart && end > nextStart) end = nextStart;
      if (!nextStart && end > dayEnd) end = dayEnd;
      // A scheduled show with no duration runs until the next one.
      if (!show.durationSec && nextStart) end = nextStart;
      return makeProgramme(channel, show, start, end, 'scheduled');
    }).filter((p) => new Date(p.endsAt) > new Date(p.startsAt));
  }

  // Rotation: loop in order from midnight, clipped at day end.
  const ordered = [...list].sort(bySortOrder);
  const out = [];
  let cursor = dayStart;
  let guard = 0;
  while (cursor < dayEnd && guard < 1000) {
    guard += 1;
    for (const show of ordered) {
      if (cursor >= dayEnd) break;
      const { sec } = estimatedDuration(show);
      const end = new Date(Math.min(dayEnd.getTime(), cursor.getTime() + Math.max(sec, 60) * 1000));
      out.push(makeProgramme(channel, show, cursor, end, 'rotation'));
      cursor = end;
    }
  }
  return out;
}

const channelMode = (channel, shows) => {
  if (settingsOf(channel).enabled) return 'auto';
  const anyScheduled = (shows || []).some(
    (s) => parseTime(s.scheduleTime || s.schedule_time) !== null,
  );
  return anyScheduled ? 'scheduled' : 'rotation';
};

/** Annotated programmes overlapping [from, to). */
function guideProgrammes(channel, shows, from, to, now = new Date()) {
  let programmes;
  if (settingsOf(channel).enabled) {
    programmes = programmesForRange(channel, shows, from, to);
  } else {
    programmes = [];
    let day = startOfDay(from);
    const lastDay = startOfDay(new Date(to.getTime() - 1));
    let guard = 0;
    while (day <= lastDay && guard < 40) {
      guard += 1;
      for (const p of legacyDayProgrammes(channel, shows, day)) {
        if (new Date(p.endsAt) > from && new Date(p.startsAt) < to) programmes.push(p);
      }
      day = addDays(day, 1);
    }
  }
  return programmes
    .sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt))
    .map((p) => annotateProgramme(p, now));
}

/** Now/next/upcoming summary in the legacy schedule shape. */
function scheduleSummary(channel, shows, now = new Date()) {
  const from = new Date(now.getTime() - 12 * 3600 * 1000);
  const to = new Date(now.getTime() + 36 * 3600 * 1000);
  const programmes = guideProgrammes(channel, shows, from, to, now);
  const mode = channelMode(channel, shows);
  const current = programmes.find((p) => p.status === 'live') || null;
  const upcoming = programmes.filter((p) => new Date(p.startsAt) > now).slice(0, 6);
  const entry = (p) => (p ? {
    show: p.show, showId: p.showId, startsAt: p.startsAt, endsAt: p.endsAt,
    programmeId: p.id, source: p.source, category: p.category,
    isNew: p.isNew, catchUpAvailable: p.catchUpAvailable, catchUpUntil: p.catchUpUntil,
  } : null);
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

module.exports = {
  guideProgrammes,
  legacyDayProgrammes,
  channelMode,
  scheduleSummary,
};
