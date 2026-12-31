'use strict';
/* v11.3 + v11.4.7: parse episode/part numbers from messy real titles and
   group shows into their series. Handles Ep/Episode/E01/S01E05/Part,
   ranges (Ep 1778-1780, Episodes 6-10), Hindi markers (एपिसोड/भाग/
   अध्याय), dates in titles, and noise words (Full Episode, Latest, HD…)
   so the same serial groups together even when episode titles vary. */

const NOISE = /\b(full|latest|new|hd|4k|uhd|official|video|watch|online|with|subtitles?|english|hindi|dubbed|compilation|special|promo|trailer|teaser|clip|scene|scenes|best|top|viral|trending|update|updates|today|tomorrow|yesterday|live|stream|streaming|episode|episodes|ep|epi|part|parts|pt|season|series|show|shows|serial|drama|tv|channel|youtube)\b/gi;
const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december';

function cleanBase(t) {
  let s = ` ${String(t || '').toLowerCase()} `;
  // Drop trailing "| Channel Name" / "| 12 Dec 2026" segments: keep the
  // longest segment that still has letters after cleaning below.
  s = s.replace(new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\.?\\s+\\d{2,4}\\b`, 'gi'), ' ');
  s = s.replace(new RegExp(`\\b(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{2,4}\\b`, 'gi'), ' ');
  s = s.replace(/\b\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}\b/g, ' ');
  s = s.replace(/\b(19|20)\d{2}\b/g, ' ');
  s = s.replace(/\bS\d{1,2}\s*E\d{1,4}\b/gi, ' ');
  s = s.replace(/\b(?:episodes?|ep|epi)\.?\s*#?\s*\d{1,4}\s*(?:-|–|—|to)\s*\d{1,4}\b/gi, ' ');
  s = s.replace(/\b(?:episodes?|ep|epi|part|parts|pt)\.?\s*#?\s*\d{1,4}\b/gi, ' ');
  s = s.replace(/(?:एपिसोड|भाग|अध्याय|किस्त)\s*\d{1,4}/g, ' ');
  s = s.replace(/\bE\d{1,4}\b/gi, ' ');
  s = s.replace(/\bseason\s*\d{1,2}\b/gi, ' ');
  // Segment split: series name is usually the first meaningful segment.
  const segments = s.split(/[|•·]/).map((x) => x
    .replace(NOISE, ' ')
    .replace(/[\[\](){}:_–—\-.,!?'"]/g, ' ')
    .replace(/\b\d+\b/g, ' ')
    .replace(/\s+/g, ' ').trim())
    .filter((x) => x.length >= 1);
  if (!segments.length) return '';
  // Prefer first segment; a later much-longer segment wins only if first is tiny.
  return segments[0].length >= 2 ? segments[0]
    : segments.sort((a, b) => b.length - a.length)[0];
}

function parseEpisode(title, show = {}) {
  const t = String(title || '');
  let season = show.seasonNumber ?? show.season_number ?? null;
  let episode = show.episodeNumber ?? show.episode_number ?? null;
  let episodeEnd = null;
  let part = null;
  let m = t.match(/\bS(\d{1,2})\s*E(\d{1,4})\b/i)
    || t.match(/\bseason\s*(\d{1,2})\D{0,12}?episode\s*(\d{1,4})\b/i);
  if (m) { season = Number(m[1]); episode = Number(m[2]); }
  if (episode === null || episode === undefined) {
    // Range first: Ep 1778-1780 / Episodes 6 to 10 (compilation = starts at N)
    m = t.match(/\b(?:episodes?|ep|epi)\.?\s*#?\s*(\d{1,4})\s*(?:-|–|—|to)\s*(\d{1,4})\b/i);
    if (m) { episode = Number(m[1]); episodeEnd = Number(m[2]); }
  }
  if (episode === null || episode === undefined) {
    m = t.match(/\b(?:ep|episode|epi)\.?\s*#?\s*(\d{1,4})\b/i)
      || t.match(/(?:एपिसोड|किस्त)\s*(\d{1,4})/)
      || t.match(/\bE(\d{1,4})\b(?!\s*(?:am|pm|hrs?|min))/i);
    if (m) episode = Number(m[1]);
  }
  m = t.match(/\b(?:part|pt)\.?\s*#?\s*(\d{1,3})\b/i)
    || t.match(/(?:भाग|अध्याय)\s*(\d{1,3})/);
  if (m) part = Number(m[1]);
  const numbered = (episode !== null && episode !== undefined) || part !== null;
  return {
    season: season ?? null, episode: episode ?? null, episodeEnd,
    part, numbered, base: cleanBase(t),
  };
}

function sortShowsByEpisode(shows) {
  const decorated = (shows || []).map((s, i) => ({ s, i, p: parseEpisode(s.title, s) }));
  const groupFirst = new Map();
  for (const d of decorated) {
    const key = d.p.numbered && d.p.base ? d.p.base : `__single_${d.i}`;
    if (!groupFirst.has(key)) groupFirst.set(key, d.i);
    d.group = groupFirst.get(key);
  }
  return decorated.sort((a, b) =>
    a.group - b.group
    || (a.p.season ?? 0) - (b.p.season ?? 0)
    || (a.p.episode ?? Number.MAX_SAFE_INTEGER) - (b.p.episode ?? Number.MAX_SAFE_INTEGER)
    || (a.p.part ?? 0) - (b.p.part ?? 0)
    || a.i - b.i).map((d) => d.s);
}

const hasEpisodeNumbers = (shows) => (shows || []).some((s) => parseEpisode(s.title, s).numbered);

module.exports = { parseEpisode, sortShowsByEpisode, hasEpisodeNumbers, cleanBase };
