'use strict';
/**
 * v11.3.2 — Series Daily Flow ("like real TV").
 *
 * Numbered episodes of the same series air ONE per day at a fixed
 * daily slot: today Ep N, tomorrow Ep N+1, same time. The episode
 * index is a pure function of the Europe/London calendar date and a
 * stable anchor date, so guide/TV/phone/remote always agree with no
 * per-day database writes. A newly added/synced episode joins the
 * queue in episode order and airs the day after the previous
 * episode's day; a missing episode number never leaves a blank day
 * (the next available episode airs). After the last episode the
 * series reruns from the first episode the next day.
 */
const tz = require('./timezone');
const { parseEpisode } = require('./episodeSort');

const SLOT_MINUTES = [19 * 60, 19 * 60 + 30, 20 * 60, 20 * 60 + 30, 21 * 60,
  18 * 60 + 30, 18 * 60, 17 * 60 + 30, 21 * 60 + 30, 22 * 60, 17 * 60, 16 * 60 + 30];

const bySortOrder = (a, b) =>
  (a.sortOrder || 0) - (b.sortOrder || 0)
  || new Date(a.createdAt || a.created_at || 0) - new Date(b.createdAt || b.created_at || 0)
  || String(a.id).localeCompare(String(b.id));

function episodeLabel(parsed) {
  if (!parsed) return '';
  const bits = [];
  if (parsed.episode !== null && parsed.episode !== undefined) bits.push(`Ep ${parsed.episode}`);
  if (parsed.part !== null && parsed.part !== undefined) bits.push(`Part ${parsed.part}`);
  return bits.join(' · ');
}

function seriesNameOf(show, parsed) {
  const base = parsed?.base || '';
  if (base) return base.replace(/\b\w/g, (c) => c.toUpperCase());
  return String(show?.title || '').trim() || 'Series';
}

/** Group numbered shows into series (>=2 episodes), episodes in order. */
function groupSeries(shows) {
  const groups = new Map();
  for (const show of [...(shows || [])].filter(Boolean).sort(bySortOrder)) {
    const p = parseEpisode(show.title, show);
    if (!p.numbered || !p.base) continue;
    if (!groups.has(p.base)) groups.set(p.base, []);
    groups.get(p.base).push({ show, parsed: p });
  }
  const out = [];
  for (const [key, eps] of groups) {
    if (eps.length < 2) continue;
    eps.sort((a, b) =>
      (a.parsed.season ?? 0) - (b.parsed.season ?? 0)
      || (a.parsed.episode ?? Number.MAX_SAFE_INTEGER) - (b.parsed.episode ?? Number.MAX_SAFE_INTEGER)
      || (a.parsed.part ?? 0) - (b.parsed.part ?? 0)
      || bySortOrder(a.show, b.show));
    out.push({
      key,
      name: seriesNameOf(eps[0].show, eps[0].parsed),
      episodes: eps.map((e) => e.show),
      parsed: eps.map((e) => e.parsed),
    });
  }
  return out;
}

const dayNumber = (date) => {
  const [y, m, d] = tz.dayKey(date instanceof Date ? date : new Date(date)).split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
};

function anchorDayNumber(channel, shows, settings) {
  const anchor = settings?.seriesFlowAnchor;
  if (typeof anchor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(anchor)) {
    const [y, m, d] = anchor.split('-').map(Number);
    return Math.round(Date.UTC(y, m - 1, d) / 86400000);
  }
  const candidates = [channel?.createdAt, channel?.created_at,
    ...(shows || []).map((s) => s.createdAt || s.created_at)]
    .map((v) => (v ? new Date(v).getTime() : NaN))
    .filter(Number.isFinite);
  if (candidates.length) return dayNumber(new Date(Math.min(...candidates)));
  return dayNumber(new Date());
}

const fmtSlot = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

function slotMinutesFor(group, index) {
  for (const show of group.episodes) {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(show.scheduleTime || show.schedule_time || '').trim());
    if (m) return Number(m[1]) * 60 + Number(m[2]);
  }
  return SLOT_MINUTES[index % SLOT_MINUTES.length];
}

/**
 * Flow plan for one London calendar day.
 * Returns [{ key, name, episodes, count, index, today, tomorrow,
 *   yesterday, todayLabel, tomorrowLabel, slotMinutes, slotTime }]
 * today/tomorrow/yesterday are show objects (tomorrow wraps to the
 * first episode after the finale — rerun).
 */
const NON_SERIES = /\b(movie|movies|film|films|song|songs|music|bollywood beats|hits|jukebox|album|remix|dj)\b/i;
const SERIES_HINT = /\b(serial|series|drama|entertainment|kids|cartoon|devotional|katha|comedy|family)\b/i;
/**
 * Fixed daily flow is ONLY for series/serial channels (Dhruvin,
 * 2026-12-31): movie and song/music channels keep their rotation
 * untouched. Studio toggle off always wins; a movie/music channel
 * needs explicit seriesDailyFlowForce to opt in.
 */
function isSeriesChannel(channel, shows, settings = {}) {
  if (settings.seriesDailyFlow === false) return false;
  const label = `${channel?.category || ''} ${channel?.name || ''}`;
  if (NON_SERIES.test(label) && !SERIES_HINT.test(String(channel?.category || ''))) {
    return settings.seriesDailyFlowForce === true;
  }
  return true;
}

function flowForDay(channel, shows, date, settings = {}) {
  if (!isSeriesChannel(channel, shows, settings)) return [];
  const groups = groupSeries(shows);
  if (!groups.length) return [];
  const diff = dayNumber(date) - anchorDayNumber(channel, shows, settings);
  const usedSlots = new Set();
  const slotFor = (g, gi) => {
    let slot = slotMinutesFor(g, gi);
    if (usedSlots.has(slot)) {
      slot = SLOT_MINUTES.find((s) => !usedSlots.has(s))
        ?? (Math.max(...usedSlots) + 30) % (24 * 60);
    }
    usedSlots.add(slot);
    return slot;
  };
  return groups.map((g, gi) => {
    const count = g.episodes.length;
    const index = ((diff % count) + count) % count;
    const at = (i) => g.episodes[((i % count) + count) % count];
    const labelAt = (i) => episodeLabel(g.parsed[((i % count) + count) % count]);
    const slotMinutes = slotFor(g, gi);
    return {
      key: g.key,
      name: g.name,
      episodes: g.episodes,
      count,
      index,
      today: at(index),
      tomorrow: at(index + 1),
      yesterday: at(index - 1),
      todayLabel: labelAt(index),
      tomorrowLabel: labelAt(index + 1),
      yesterdayLabel: labelAt(index - 1),
      slotMinutes,
      slotTime: fmtSlot(slotMinutes),
    };
  });
}

const flowEpisodeIds = (flow) =>
  new Set((flow || []).flatMap((f) => f.episodes.map((s) => s.id)));

/** Studio/API summary (no full show objects). */
function flowSummary(channel, shows, date, settings = {}) {
  return flowForDay(channel, shows, date, settings).map((f) => ({
    key: f.key,
    name: f.name,
    count: f.count,
    slotTime: f.slotTime,
    today: { showId: f.today.id, title: f.today.title, label: f.todayLabel },
    tomorrow: { showId: f.tomorrow.id, title: f.tomorrow.title, label: f.tomorrowLabel },
    yesterday: { showId: f.yesterday.id, title: f.yesterday.title, label: f.yesterdayLabel },
  }));
}

module.exports = {
  groupSeries, flowForDay, flowSummary, flowEpisodeIds, isSeriesChannel,
  episodeLabel, seriesNameOf, anchorDayNumber, SLOT_MINUTES,
};
