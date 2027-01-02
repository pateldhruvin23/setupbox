/* Telnexa v11.4.7 — Live Score strip logic (pure, unit-tested).
   Score must be impossible to miss: strip on Home/Watch/Guide,
   polling fallback, clean clock formatting, honest empty state. */

export const SCORE_POLL_MS = 30000;
export const SCORE_RETRY_MS = 10000;

export const SPORT_ICONS = {
  cricket: '🏏', football: '⚽', tennis: '🎾', badminton: '🏸',
  hockey: '🏑', kabaddi: '🤼', basketball: '🏀', volleyball: '🏐',
  'table-tennis': '🏓', golf: '⛳', motorsport: '🏎️', other: '🏆',
};

/* SportScore sends clock as an ISO timestamp for some sports and as
   "67'" / "Q3 04:12" for others. Never dump a raw ISO string. */
export function formatMatchClock(clock) {
  const raw = String(clock || '').trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleTimeString('en-GB', {
        hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London',
      });
    }
    return '';
  }
  return raw;
}

export function matchDetailLine(m) {
  if (!m) return '';
  const summary = String(m.summary || '').trim();
  const parts = [
    m.competition || m.format,
    m.sport === 'cricket' && m.overs ? `${m.overs} overs` : null,
    m.period,
    formatMatchClock(m.clock),
    summary && summary.toLowerCase() !== 'live' ? summary : null,
  ].filter(Boolean);
  return [...new Set(parts)].join(' · ');
}

export function pickTopMatch(matches, selId) {
  const list = Array.isArray(matches) ? matches : [];
  if (!list.length) return null;
  return list.find((x) => x.id === selId)
    || list.find((x) => x.status === 'live')
    || list[0];
}

/* kind: 'live' (a match to show), 'empty' (show the slim no-match
   strip — never silently nothing), 'off' (admin disabled scores). */
export function scoreStripState({ matches, enabled = true } = {}) {
  if (enabled === false) return { kind: 'off', match: null };
  const match = pickTopMatch(matches);
  return match ? { kind: 'live', match } : { kind: 'empty', match: null };
}

export function scoreLine(m) {
  if (!m) return '';
  return `${m.teamA} ${m.scoreA || '—'} vs ${m.teamB} ${m.scoreB || '—'}`;
}

/* v11.4.9 pin/unpin: pinned (default) = mini strip everywhere
   (Home/Watch/Guide); unpinned = Home only. Per-device choice in
   localStorage, works signed-out; account sync not needed. */
export const SCORE_PIN_KEY = 'telnexa_score_pinned';
export function scorePinned(stored) {
  return stored !== '0'; // default pinned = current behaviour
}
export function scoreStripVisible({ pinned = true, surface = 'home' } = {}) {
  return pinned || surface === 'home';
}
