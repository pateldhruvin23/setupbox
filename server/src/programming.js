'use strict';
/**
 * v7 — 24/7 auto programming ("AI programme guide", rule-based).
 *
 * A channel with programming enabled gets a full, gap-free day of
 * programmes generated deterministically from its shows:
 *  - Same channel + same day + same shows/settings => identical schedule
 *    on every TV/phone/server (seeded RNG, no Math.random, no clock
 *    dependence beyond the day itself). New auto-synced uploads simply
 *    join the rotation the next time the day is generated.
 *  - Manually scheduled shows (scheduleTime) and pinned shows are fixed
 *    points; auto programming fills the gaps around them.
 *  - Rules: no back-to-back repeats (when >1 show), a no-repeat window,
 *    category/daypart preferences (morning/afternoon/evening/night),
 *    premiere/new-upload priority in prime slots, optional shuffle.
 *  - Regenerate daily or weekly (weekly = the seed changes per week, so
 *    each day of the week differs but the whole week is stable).
 *  - Missing durations are estimated by media type and flagged
 *    durationEstimated so the UI can label them.
 *
 * No external AI key is needed; this is a smart scheduler, not an LLM.
 */

const tz = require('./timezone');
const { flowForDay, flowEpisodeIds } = require('./seriesFlow');

const CATEGORIES = [
  'General', 'News', 'Movies', 'Music', 'Kids', 'Sports', 'Comedy',
  'Drama', 'Documentary', 'Devotional', 'Education', 'Food', 'Travel',
  'Tech', 'Gaming', 'Lifestyle',
];

const DAYPARTS = [
  { key: 'night', label: 'Night', from: 0, to: 6 },
  { key: 'morning', label: 'Morning', from: 6, to: 12 },
  { key: 'afternoon', label: 'Afternoon', from: 12, to: 18 },
  { key: 'evening', label: 'Evening', from: 18, to: 23 },
  { key: 'late', label: 'Late night', from: 23, to: 24 },
];

/** Which dayparts a category suits best (soft preference, not a ban). */
const CATEGORY_DAYPARTS = {
  news: ['morning', 'evening'],
  kids: ['morning', 'afternoon'],
  education: ['morning', 'afternoon'],
  devotional: ['morning', 'evening'],
  food: ['morning', 'afternoon', 'evening'],
  sports: ['afternoon', 'evening'],
  movies: ['afternoon', 'evening', 'late'],
  drama: ['afternoon', 'evening'],
  comedy: ['afternoon', 'evening'],
  music: ['morning', 'afternoon', 'evening', 'late'],
  documentary: ['afternoon', 'evening'],
  travel: ['morning', 'afternoon'],
  tech: ['afternoon', 'evening'],
  gaming: ['afternoon', 'evening', 'late'],
  lifestyle: ['morning', 'afternoon'],
};

const DEFAULT_PROGRAMMING = {
  enabled: false,
  shuffle: true,
  noRepeatHours: 4,
  dayparts: true,
  premierePriority: true,
  regenerate: 'daily', // 'daily' | 'weekly'
  seedOffset: 0,
  seriesOrder: false, // v10.5: episodes play in sequence, no shuffle skip
  seriesDailyFlow: true, // v11.3.2: next episode next day at a fixed slot
  seriesFlowAnchor: null, // 'YYYY-MM-DD' London date Ep-queue day 0 (null = channel start)
  ai: null, // v10.5 smart-channel metadata (banner/tagline/premium/refresh)
  pins: [], // [{ showId, time: 'HH:MM', days: [0..6] | null }]
};

const parseJson = (v) => {
  if (!v) return null;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return null; }
};

function parseTime(value) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function normalizeCategory(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const found = CATEGORIES.find((c) => c.toLowerCase() === raw.toLowerCase());
  return found || raw.slice(0, 40);
}

/** Merge + validate programming settings from storage or a request body. */
function normalizeProgramming(input, current) {
  const base = { ...DEFAULT_PROGRAMMING, ...(parseJson(current) || {}) };
  const src = parseJson(input);
  if (!src || typeof src !== 'object') return { ...base, pins: normalizePins(base.pins) };
  const out = { ...base };
  if (src.enabled !== undefined) out.enabled = !!src.enabled;
  if (src.shuffle !== undefined) out.shuffle = !!src.shuffle;
  if (src.dayparts !== undefined) out.dayparts = !!src.dayparts;
  if (src.premierePriority !== undefined) out.premierePriority = !!src.premierePriority;
  if (src.noRepeatHours !== undefined) {
    const n = Number(src.noRepeatHours);
    out.noRepeatHours = Number.isFinite(n) ? Math.max(0, Math.min(24, n)) : base.noRepeatHours;
  }
  if (src.regenerate !== undefined) {
    out.regenerate = src.regenerate === 'weekly' ? 'weekly' : 'daily';
  }
  if (src.seedOffset !== undefined) {
    const n = Number(src.seedOffset);
    out.seedOffset = Number.isInteger(n) ? Math.max(0, Math.min(1000000, n)) : base.seedOffset;
  }
  if (src.seriesOrder !== undefined) out.seriesOrder = !!src.seriesOrder;
  if (src.seriesDailyFlow !== undefined) out.seriesDailyFlow = !!src.seriesDailyFlow;
  if (src.seriesFlowAnchor !== undefined) {
    out.seriesFlowAnchor = (typeof src.seriesFlowAnchor === 'string'
      && /^\d{4}-\d{2}-\d{2}$/.test(src.seriesFlowAnchor)) ? src.seriesFlowAnchor : null;
  }
  if (src.ai !== undefined) out.ai = (src.ai && typeof src.ai === 'object') ? src.ai : null;
  if (src.pins !== undefined) out.pins = normalizePins(src.pins);
  else out.pins = normalizePins(out.pins);
  return out;
}

function normalizePins(pins) {
  if (!Array.isArray(pins)) return [];
  const out = [];
  for (const p of pins.slice(0, 48)) {
    const showId = String(p?.showId || p?.show_id || '').trim();
    const time = String(p?.time || '').trim();
    if (!showId || parseTime(time) === null) continue;
    let days = null;
    if (Array.isArray(p.days) && p.days.length) {
      days = [...new Set(p.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))];
      if (!days.length) days = null;
    }
    out.push({ showId, time, days });
  }
  return out;
}

const settingsOf = (channel) => normalizeProgramming(channel?.programmingSettings ?? channel?.programming_settings);

/* ---------------- deterministic RNG ---------------- */
function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// v8.0.2: broadcast-timezone calendar (not server-local). Guide, TV,
// phone and remote must agree on "today", midnight and wall times.
const { dayKey, startOfDay, addDays } = tz;

function weekKey(d) {
  // ISO-ish week key (Monday-based) for weekly regeneration.
  const day = startOfDay(d);
  const dow = (tz.weekdayOf(day) + 6) % 7; // Mon=0
  const monday = addDays(day, -dow);
  return `w:${dayKey(monday)}`;
}

const durationOf = (show) => {
  const d = Number(show?.durationSec ?? show?.duration_sec);
  return Number.isFinite(d) && d > 0 ? d : null;
};
function estimatedDuration(show) {
  const known = durationOf(show);
  if (known) return { sec: Math.max(60, Math.min(6 * 3600, known)), estimated: false };
  const type = show?.mediaType || show?.media_type || 'show';
  const sec = type === 'movie' ? 5400 : type === 'episode' ? 1800 : 1800;
  return { sec, estimated: true };
}

const categoryOf = (show, channel) =>
  normalizeCategory(show?.category) || normalizeCategory(channel?.category) || 'General';

function isNewShow(show, dayStart) {
  const added = show?.autoAddedAt || show?.auto_added_at || show?.createdAt || show?.created_at;
  if (!added) return false;
  const t = new Date(added).getTime();
  if (!Number.isFinite(t)) return false;
  // "New" for the week after it lands (auto-synced uploads included).
  return dayStart.getTime() - t < 7 * 24 * 3600 * 1000 && t <= dayStart.getTime() + 24 * 3600 * 1000;
}

const daypartAt = (date) => {
  const h = tz.hourOf(date);
  return DAYPARTS.find((p) => h >= p.from && h < p.to) || DAYPARTS[0];
};
const isPrime = (date) => {
  const h = tz.hourOf(date);
  return h >= 18 && h < 23;
};

const bySortOrder = (a, b) =>
  (a.sortOrder || 0) - (b.sortOrder || 0)
  || new Date(a.createdAt || 0) - new Date(b.createdAt || 0)
  || String(a.id).localeCompare(String(b.id));

function makeProgramme(channel, show, start, end, source, dayStart, seriesFlow = null) {
  const { estimated } = estimatedDuration(show);
  const category = categoryOf(show, channel);
  return {
    id: `${channel?.id || 'channel'}:${start.toISOString()}:${show.id}`,
    channelId: channel?.id || show.channelId || null,
    showId: show.id,
    show,
    startsAt: start.toISOString(),
    endsAt: end.toISOString(),
    durationSec: Math.max(0, Math.round((end - start) / 1000)),
    source, // 'auto' | 'pinned' | 'scheduled'
    category,
    isNew: isNewShow(show, dayStart),
    isPremiere: isNewShow(show, dayStart) && source !== 'auto' ? true : isNewShow(show, dayStart),
    durationEstimated: estimated,
    ...(seriesFlow ? { seriesFlow } : {}),
  };
}

/**
 * Generate one full day (local midnight -> next midnight), gap-free.
 * Fixed points (scheduled shows + pins) win; auto shows fill the gaps.
 * Returns [] when the channel has no shows.
 */
function generateDayProgrammes(channel, shows, date, settingsOverride) {
  const list = (shows || []).filter(Boolean);
  if (!list.length) return [];
  const settings = normalizeProgramming(settingsOverride, settingsOf(channel));
  const dayStart = startOfDay(date instanceof Date ? date : new Date(date));
  const dayEnd = addDays(dayStart, 1);
  const byId = new Map(list.map((s) => [s.id, s]));

  // v11.3.2 Series Daily Flow: today's episode of each series is a
  // fixed point at its daily slot; other episodes stay out of the
  // filler so tomorrow's episode never airs early.
  const flow = flowForDay(channel, list, dayStart, settings);
  const flowIds = flowEpisodeIds(flow);
  // Fixed points for this weekday.
  const fixed = [];
  for (const f of flow) {
    fixed.push({
      show: f.today, start: tz.wallTimeOnDay(dayStart, f.slotMinutes), source: 'series-flow',
      seriesFlow: {
        series: f.name, label: f.todayLabel, slotTime: f.slotTime, count: f.count,
        tomorrowLabel: f.tomorrowLabel, tomorrowTitle: f.tomorrow.title,
      },
    });
  }
  for (const show of list) {
    if (flowIds.has(show.id)) continue; // flow slot wins for series episodes
    const minutes = parseTime(show.scheduleTime || show.schedule_time);
    if (minutes !== null) {
      fixed.push({ show, start: tz.wallTimeOnDay(dayStart, minutes), source: 'scheduled' });
    }
  }
  for (const pin of settings.pins) {
    const show = byId.get(pin.showId);
    if (!show || flowIds.has(show.id)) continue;
    if (pin.days && !pin.days.includes(tz.weekdayOf(dayStart))) continue;
    const minutes = parseTime(pin.time);
    if (minutes === null) continue;
    fixed.push({ show, start: tz.wallTimeOnDay(dayStart, minutes), source: 'pinned' });
  }
  fixed.sort((a, b) => a.start - b.start || bySortOrder(a.show, b.show));
  // Drop fixed points that overlap an earlier fixed point.
  const fixedKept = [];
  for (const f of fixed) {
    const prev = fixedKept[fixedKept.length - 1];
    if (prev && f.start < prev.end) continue;
    const { sec } = estimatedDuration(f.show);
    f.end = new Date(Math.min(dayEnd.getTime(), f.start.getTime() + sec * 1000));
    if (f.end > f.start) fixedKept.push(f);
  }

  const periodKey = settings.regenerate === 'weekly' ? weekKey(dayStart) : dayKey(dayStart);
  const seed = hashSeed([
    channel?.id || 'channel', periodKey, tz.weekdayOf(dayStart),
    settings.seedOffset, settings.shuffle ? 'shuffle' : 'order',
    list.map((s) => s.id).sort().join(','),
  ].join('|'));
  const rng = mulberry32(seed);

  let ordered = [...list].sort(bySortOrder).filter((s) => !flowIds.has(s.id));
  if (!ordered.length && flow.length) ordered = flow.map((f) => f.today);
  if (!ordered.length) ordered = [...list].sort(bySortOrder);
  const programmes = [];
  const lastUsedAt = new Map(); // showId -> last start ms
  let lastShowId = null;
  let orderPointer = Math.floor(rng() * ordered.length);

  const pickShow = (slotStart) => {
    const part = daypartAt(slotStart);
    const noRepeatMs = settings.noRepeatHours * 3600 * 1000;
    const score = (show) => {
      let s = settings.shuffle ? rng() : 0;
      const cat = categoryOf(show, channel).toLowerCase();
      if (settings.dayparts && (CATEGORY_DAYPARTS[cat] || []).includes(part.key)) s += 1.6;
      if (settings.premierePriority && isNewShow(show, dayStart)) {
        s += isPrime(slotStart) ? 2.2 : 0.7;
      }
      // Long-unseen shows drift back in.
      const last = lastUsedAt.get(show.id);
      if (last !== undefined) s += Math.min(0.8, (slotStart.getTime() - last) / (12 * 3600 * 1000));
      return s;
    };
    if (!settings.shuffle || settings.seriesOrder) {
      // Rotation order, but skip ahead for a daypart/premiere match and
      // never repeat back-to-back or inside the no-repeat window when an
      // alternative exists.
      for (let step = 0; step < ordered.length; step += 1) {
        const cand = ordered[(orderPointer + step) % ordered.length];
        if (ordered.length > 1 && cand.id === lastShowId) continue;
        const last = lastUsedAt.get(cand.id);
        if (ordered.length > 1 && last !== undefined && slotStart.getTime() - last < noRepeatMs) continue;
        const cat = categoryOf(cand, channel).toLowerCase();
        const daypartOk = settings.seriesOrder || !settings.dayparts || !(CATEGORY_DAYPARTS[cat])
          || CATEGORY_DAYPARTS[cat].includes(part.key);
        if (!daypartOk && step < ordered.length - 1) continue;
        orderPointer = (orderPointer + step + 1) % ordered.length;
        return cand;
      }
      const cand = ordered[orderPointer % ordered.length];
      orderPointer = (orderPointer + 1) % ordered.length;
      return cand;
    }
    let pool = ordered.filter((s) => ordered.length === 1 || s.id !== lastShowId);
    const fresh = pool.filter((s) => {
      const last = lastUsedAt.get(s.id);
      return last === undefined || slotStart.getTime() - last >= noRepeatMs;
    });
    if (fresh.length) pool = fresh;
    let best = pool[0];
    let bestScore = -Infinity;
    for (const show of pool) {
      const s = score(show);
      if (s > bestScore) { bestScore = s; best = show; }
    }
    return best;
  };

  const fillGap = (gapStart, gapEnd) => {
    let cursor = new Date(gapStart);
    let guard = 0;
    while (cursor < gapEnd && guard < 500) {
      guard += 1;
      const show = pickShow(cursor);
      const { sec } = estimatedDuration(show);
      // Short clips get a 5-minute slot so the guide stays readable;
      // the player auto-advances when the video itself ends.
      const slotSec = Math.max(sec, 300);
      const end = new Date(Math.min(gapEnd.getTime(), cursor.getTime() + slotSec * 1000));
      if (end <= cursor) break;
      programmes.push(makeProgramme(channel, show, cursor, end, 'auto', dayStart));
      lastUsedAt.set(show.id, cursor.getTime());
      lastShowId = show.id;
      cursor = end;
    }
  };

  let cursor = dayStart;
  for (const f of fixedKept) {
    if (f.start > cursor) fillGap(cursor, f.start);
    programmes.push(makeProgramme(channel, f.show, f.start, f.end, f.source, dayStart, f.seriesFlow || null));
    lastUsedAt.set(f.show.id, f.start.getTime());
    lastShowId = f.show.id;
    cursor = f.end;
  }
  if (cursor < dayEnd) fillGap(cursor, dayEnd);

  programmes.sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
  return programmes;
}

/** Programmes overlapping [from, to) for an auto-programmed channel. */
function programmesForRange(channel, shows, from, to, settingsOverride) {
  const out = [];
  let day = startOfDay(from);
  const lastDay = startOfDay(new Date(to.getTime() - 1));
  let guard = 0;
  while (day <= lastDay && guard < 40) {
    guard += 1;
    for (const p of generateDayProgrammes(channel, shows, day, settingsOverride)) {
      if (new Date(p.endsAt) > from && new Date(p.startsAt) < to) out.push(p);
    }
    day = addDays(day, 1);
  }
  return out.sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
}

/* ---------------- catch-up ---------------- */
const CATCHUP_DAYS = 7;

/**
 * Annotate a programme with catch-up state relative to `now`.
 * Catch-up is available once a programme has started (watch from the
 * start while it airs, or after) until 7 days after it ends.
 */
function catchUpState(programme, now = new Date()) {
  const start = new Date(programme.startsAt);
  const end = new Date(programme.endsAt);
  const until = new Date(end.getTime() + CATCHUP_DAYS * 24 * 3600 * 1000);
  const status = now < start ? 'upcoming' : now < end ? 'live' : 'past';
  return {
    status,
    catchUpAvailable: status !== 'upcoming' && now <= until,
    catchUpUntil: until.toISOString(),
    expired: status === 'past' && now > until,
  };
}

const annotateProgramme = (programme, now = new Date()) => ({
  ...programme,
  ...catchUpState(programme, now),
});

module.exports = {
  CATEGORIES,
  DAYPARTS,
  CATEGORY_DAYPARTS,
  DEFAULT_PROGRAMMING,
  CATCHUP_DAYS,
  normalizeCategory,
  normalizeProgramming,
  normalizePins,
  settingsOf,
  generateDayProgrammes,
  programmesForRange,
  catchUpState,
  annotateProgramme,
  estimatedDuration,
  categoryOf,
  isNewShow,
  daypartAt,
  startOfDay,
  addDays,
  dayKey,
  parseTime,
};
