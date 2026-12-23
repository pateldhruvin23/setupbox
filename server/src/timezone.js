'use strict';
/**
 * v8.0.2 — one broadcast timezone for guide + playback.
 *
 * Schedule times ("20:00"), rotation midnight, dayparts and guide days
 * are wall-clock concepts. They must mean the same thing on the server
 * (Render runs UTC), the TV and the phone (Europe/London for this
 * deployment) — otherwise the guide says one programme is ON NOW while
 * playback follows a different clock. All schedule maths therefore
 * goes through this module, in APP_TIMEZONE (default Europe/London),
 * DST-safe via Intl. Instants exchanged with clients stay ISO/UTC.
 */

function resolveTimeZone() {
  const wanted = String(process.env.APP_TIMEZONE || 'Europe/London').trim();
  try {
    // Throws RangeError for an unknown zone.
    new Intl.DateTimeFormat('en-GB', { timeZone: wanted });
    return wanted;
  } catch {
    return 'Europe/London';
  }
}
const TIME_ZONE = resolveTimeZone();

const formatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23', weekday: 'short',
});
const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of an instant in the broadcast timezone. */
function zonedParts(date) {
  const d = date instanceof Date ? date : new Date(date);
  const parts = {};
  for (const p of formatter.formatToParts(d)) parts[p.type] = p.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAYS[parts.weekday] ?? 0,
  };
}

/** Offset (zoned wall clock minus UTC) in ms at an instant. */
function offsetMs(date) {
  const p = zonedParts(date);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/**
 * Instant for a wall-clock time in the broadcast timezone.
 * DST gaps (spring-forward nonexistent times) resolve to the first
 * valid instant after the gap; overlaps pick the first occurrence.
 */
function zonedTimeToUtc(year, month, day, hour = 0, minute = 0, second = 0) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  let utc = guess - offsetMs(new Date(guess));
  // Re-check with the offset at the candidate instant (DST edges).
  const refined = guess - offsetMs(new Date(utc));
  if (refined !== utc) utc = refined;
  return new Date(utc);
}

/** Instant of broadcast-timezone midnight containing `date`. */
function startOfDay(date) {
  const p = zonedParts(date instanceof Date ? date : new Date(date));
  return zonedTimeToUtc(p.year, p.month, p.day);
}

/** Broadcast calendar day `n` days after the day containing `date`, at midnight. */
function addDays(date, n) {
  const p = zonedParts(date instanceof Date ? date : new Date(date));
  const shifted = new Date(Date.UTC(p.year, p.month - 1, p.day + n));
  return zonedTimeToUtc(
    shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate(),
  );
}

const dayKey = (date) => {
  const p = zonedParts(date instanceof Date ? date : new Date(date));
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
};

const weekdayOf = (date) => zonedParts(date).weekday;
const hourOf = (date) => zonedParts(date).hour;

/** Instant of `minutes` past broadcast midnight on the day containing `date`. */
function wallTimeOnDay(date, minutes) {
  const p = zonedParts(date instanceof Date ? date : new Date(date));
  return zonedTimeToUtc(p.year, p.month, p.day, Math.floor(minutes / 60), minutes % 60);
}

module.exports = {
  TIME_ZONE,
  zonedParts,
  zonedTimeToUtc,
  startOfDay,
  addDays,
  dayKey,
  weekdayOf,
  hourOf,
  wallTimeOnDay,
};
