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


/** v11.4.4 SportScore free API (sportscore.com/developers).
 * GET https://sportscore.com/api/widget/matches/?sport=football|basketball|cricket|tennis&limit=1..50
 * No key needed; optional SPORTSCORE_API_KEY sent as X-Api-Key.
 * Free terms: ~10,000 req/24h/IP, 60s edge cache, visible dofollow
 * credit link to https://sportscore.com/ (shown in Live Score UI). */
const SPORTSCORE_SPORTS = ['football', 'basketball', 'cricket', 'tennis'];
const SPORTSCORE_CREDIT = { label: 'Powered by SportScore', url: 'https://sportscore.com/' };
function normalizeSportScoreSports(v) {
  const list = Array.isArray(v) ? v : SPORTSCORE_SPORTS;
  const out = [...new Set(list.map((x) => str(x, 20).toLowerCase())
    .filter((x) => SPORTSCORE_SPORTS.includes(x)))];
  return out;
}
function sportScoreSettings(v109 = {}) {
  return {
    enabled: v109.sportScoreEnabled !== false,
    sports: normalizeSportScoreSports(v109.sportScoreSports),
  };
}
function sportScoreUrl(sport, limit = 10, src = 'telnexa', base = 'https://sportscore.com') {
  const sp = SPORTSCORE_SPORTS.includes(sport) ? sport : 'football';
  const lim = Math.min(50, Math.max(1, Math.floor(Number(limit) || 10)));
  const b = String(base || 'https://sportscore.com').replace(/\/$/, '');
  return `${b}/api/widget/matches/?sport=${sp}&limit=${lim}&src=${encodeURIComponent(src)}`;
}
function sportScoreStatus(x = {}) {
  const raw = str(x.status ?? x.state ?? x.phase, 60);
  const low = raw.toLowerCase();
  if (/^(ft|full.?time|finished|ended|completed|final|after extra|penalties)$/.test(low)
    || /finish|full.?time|ended/.test(low)) return 'completed';
  if (/half.?time|^ht$|break|interval/.test(low)) return 'half-time';
  if (/live|in.?play|playing|1st|2nd|first half|second half|quarter|set \d|innings/.test(low)
    || /^\d{1,3}('|\+\d+')?$/.test(raw)) return 'live';
  if (x.home_score != null || x.away_score != null || x.homeScore != null) {
    return /not started|scheduled|upcoming|ns/.test(low) ? 'upcoming' : 'live';
  }
  return 'upcoming';
}
/** Map SportScore {matches:[{home,away,home_score,away_score,status,
 * competition,slug,...}]} to Telnexa match patches. Scores may be null
 * pre-kickoff and come back as strings. Unknown shape -> []. */
function parseSportScore(payload, sport) {
  const sp = SPORTSCORE_SPORTS.includes(sport) ? sport : normalizeSport(sport, 'other');
  const list = Array.isArray(payload) ? payload
    : Array.isArray(payload?.matches) ? payload.matches
    : Array.isArray(payload?.data) ? payload.data : [];
  return list.slice(0, 50).map((x) => {
    const teamA = str(x.home?.name || x.home || x.homeTeam || x.teamA, 60);
    const teamB = str(x.away?.name || x.away || x.awayTeam || x.teamB, 60);
    if (!teamA || !teamB) return null;
    const slug = str(x.slug || x.id || x.matchId, 100);
    const status = sportScoreStatus(x);
    const clockRaw = str(x.minute ?? x.clock ?? x.time ?? x.elapsed, 30);
    return {
      externalId: `sportscore:${sp}:${slug || `${teamA}-vs-${teamB}`.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      sport: sp,
      competition: str(x.competition?.name || x.competition || x.league || x.tournament, 100),
      teamA, teamB,
      scoreA: x.home_score == null && x.homeScore == null ? '' : str(x.home_score ?? x.homeScore, 40),
      scoreB: x.away_score == null && x.awayScore == null ? '' : str(x.away_score ?? x.awayScore, 40),
      clock: clockRaw && /^\d+$/.test(clockRaw) ? `${clockRaw}'` : clockRaw,
      period: str(x.period || x.phase, 40),
      overs: str(x.overs, 20),
      summary: str(x.statusText || x.summary || (status === 'live' ? str(x.status, 60) : ''), 300),
      venue: str(x.venue?.name || x.venue, 120),
      format: str(x.format, 30),
      startsAt: x.kickoff || x.start_time || x.startsAt || x.date || undefined,
      status,
      source: 'sportscore',
    };
  }).filter(Boolean);
}
/** Manual scores always win: a SportScore patch for a fixture an admin
 * already entered manually (same sport + teams) is skipped, never
 * overwriting the manual score. Returns {apply, skippedManual}. */
function mergeSportScore(existing = [], patches = []) {
  const key = (m) => `${normalizeSport(m.sport)}|${str(m.teamA, 60).toLowerCase()}|${str(m.teamB, 60).toLowerCase()}`;
  const manualKeys = new Set(existing.filter((m) => (m.source || 'manual') === 'manual').map(key));
  const apply = []; let skippedManual = 0;
  for (const patch of patches) {
    if (manualKeys.has(key(patch))) { skippedManual++; continue; }
    apply.push(patch);
  }
  return { apply, skippedManual };
}
/** Backoff after failed polls: interval, x2, x4 ... capped 30 min. */
function backoffMs(intervalMs, failures) {
  const f = Math.max(0, Math.floor(Number(failures) || 0));
  return Math.min(1800000, Math.max(60000, intervalMs) * (2 ** Math.min(f, 5)));
}
module.exports = { SPORTS, SPORT_ICONS, STATUSES, normalizeSport, normalizeLiveMatch,
  scoreLine, sportIcon, parseApiPayload, pollIntervalMs, apiConfigured, apiUrl, apiKey,
  SPORTSCORE_SPORTS, SPORTSCORE_CREDIT, normalizeSportScoreSports, sportScoreSettings,
  sportScoreUrl, sportScoreStatus, parseSportScore, mergeSportScore, backoffMs };
