'use strict';
/** v11.4.3 Live Score (any sport) pure logic.
 * Manual admin update is always free and is the default. An optional
 * licensed score API (CRICKET_API_URL / CRICKET_API_KEY, kept names for
 * compatibility) may poll in; no pirated streams/scores are fetched. */
const str = (v, m = 300) => String(v ?? '').trim().slice(0, m);
const SPORTS = ['cricket', 'football', 'tennis', 'badminton', 'hockey', 'kabaddi',
  'basketball', 'volleyball', 'table-tennis', 'golf', 'motorsport', 'other'];
const SPORT_ICONS = { cricket: '🏏', football: '⚽', tennis: '🎾', badminton: '🏸',
  hockey: '🏑', kabaddi: '🤼', basketball: '🏀', volleyball: '🏐',
  'table-tennis': '🏓', golf: '⛳', motorsport: '🏎️', other: '🏆' };
const STATUSES = ['upcoming', 'live', 'break', 'innings-break', 'half-time', 'completed'];
function normalizeSport(v, fallback = 'cricket') {
  const s = str(v, 30).toLowerCase().replace(/\s+/g, '-');
  if (SPORTS.includes(s)) return s;
  if (s === 'soccer') return 'football';
  return SPORTS.includes(fallback) ? fallback : 'other';
}
/** Generic match fields layered on the old cricket shape (back-compat:
 * overs/target/ballByBall still work; clock/period/detail serve any sport). */
function normalizeLiveMatch(b = {}, base = {}) {
  const o = { ...base };
  o.sport = normalizeSport(b.sport ?? o.sport, o.sport || 'cricket');
  o.competition = str(b.competition ?? o.competition, 100);
  o.clock = str(b.clock ?? b.minute ?? o.clock, 30); // e.g. 67' , Q3 04:12
  o.period = str(b.period ?? o.period, 40); // e.g. 2nd half, Set 3, Innings 2
  o.detail = str(b.detail ?? o.detail, 200);
  if (STATUSES.includes(b.status)) o.status = b.status;
  else if (!STATUSES.includes(o.status)) o.status = 'upcoming';
  o.updatedAt = new Date().toISOString();
  return o;
}
function scoreLine(m = {}) {
  const base = `${m.teamA || 'Team A'} ${m.scoreA || '—'} vs ${m.teamB || 'Team B'} ${m.scoreB || '—'}`;
  const extra = m.sport === 'cricket' || !m.sport
    ? (m.overs ? ` (${m.overs} ov)` : '')
    : (m.clock ? ` (${m.clock})` : m.period ? ` (${m.period})` : '');
  return base + extra;
}
const sportIcon = (s) => SPORT_ICONS[normalizeSport(s)] || '🏆';
/** Parse a licensed API payload into match patches. Accepts common shapes:
 * {matches:[...]}, {data:[...]}, [...] or a single match object, with
 * teamA/teamB or home/away naming. Unknown shapes -> [] (manual fallback). */
function parseApiPayload(payload) {
  const list = Array.isArray(payload) ? payload
    : Array.isArray(payload?.matches) ? payload.matches
    : Array.isArray(payload?.data) ? payload.data
    : Array.isArray(payload?.results) ? payload.results
    : (payload && typeof payload === 'object' && (payload.teamA || payload.homeTeam || payload.home)) ? [payload]
    : [];
  return list.slice(0, 50).map((x) => {
    const teamA = str(x.teamA || x.homeTeam || x.home?.name || x.home, 60);
    const teamB = str(x.teamB || x.awayTeam || x.away?.name || x.away, 60);
    if (!teamA || !teamB) return null;
    return {
      externalId: str(x.externalId || x.id || x.matchId, 120),
      sport: normalizeSport(x.sport || x.game, 'other'),
      competition: str(x.competition || x.league || x.series, 100),
      teamA, teamB,
      scoreA: str(x.scoreA ?? x.homeScore ?? x.score?.home, 40),
      scoreB: str(x.scoreB ?? x.awayScore ?? x.score?.away, 40),
      clock: str(x.clock ?? x.minute ?? x.time, 30),
      period: str(x.period || x.phase, 40),
      overs: str(x.overs, 20),
      summary: str(x.summary || x.statusText || x.note, 300),
      venue: str(x.venue, 120),
      format: str(x.format, 30),
      status: STATUSES.includes(x.status) ? x.status
        : /live|in.?play|playing/i.test(String(x.status || '')) ? 'live'
        : /finish|complete|ended|full.?time/i.test(String(x.status || '')) ? 'completed'
        : 'upcoming',
      source: 'api',
    };
  }).filter(Boolean);
}
/** Quota-safe poll interval: min 60s, default 120s, max 1h. */
function pollIntervalMs(env = {}) {
  const sec = Number(env.SCORE_POLL_SECONDS || env.CRICKET_POLL_SECONDS);
  if (!Number.isFinite(sec) || sec <= 0) return 120000;
  return Math.min(3600000, Math.max(60000, Math.round(sec) * 1000));
}
const apiConfigured = (env = {}) => !!(env.CRICKET_API_URL || env.SCORE_API_URL);
const apiUrl = (env = {}) => env.SCORE_API_URL || env.CRICKET_API_URL || '';
const apiKey = (env = {}) => env.SCORE_API_KEY || env.CRICKET_API_KEY || '';
module.exports = { SPORTS, SPORT_ICONS, STATUSES, normalizeSport, normalizeLiveMatch,
  scoreLine, sportIcon, parseApiPayload, pollIntervalMs, apiConfigured, apiUrl, apiKey };
