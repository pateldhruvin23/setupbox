'use strict';
/* v11.3: parse Ep/Episode/E01/S01E05/Part numbers from show titles and
   auto-organise shows within their series group by episode/part. */

function parseEpisode(title, show = {}) {
  const t = String(title || '');
  let season = show.seasonNumber ?? show.season_number ?? null;
  let episode = show.episodeNumber ?? show.episode_number ?? null;
  let part = null;
  let m = t.match(/\bS(\d{1,2})\s*E(\d{1,4})\b/i)
    || t.match(/\bseason\s*(\d{1,2})\D{0,12}?episode\s*(\d{1,4})\b/i);
  if (m) { season = Number(m[1]); episode = Number(m[2]); }
  if (episode === null || episode === undefined) {
    m = t.match(/\b(?:ep|episode|epi)\.?\s*#?\s*(\d{1,4})\b/i)
      || t.match(/\bE(\d{1,4})\b(?!\s*(?:am|pm|hrs?|min))/i);
    if (m) episode = Number(m[1]);
  }
  m = t.match(/\b(?:part|pt)\.?\s*#?\s*(\d{1,3})\b/i);
  if (m) part = Number(m[1]);
  const numbered = episode !== null && episode !== undefined || part !== null;
  // Series base = title with markers/numbers stripped, for grouping.
  const base = t.toLowerCase()
    .replace(/\bS\d{1,2}\s*E\d{1,4}\b/gi, ' ')
    .replace(/\bseason\s*\d{1,2}\b/gi, ' ')
    .replace(/\b(?:ep|episode|epi|part|pt)\.?\s*#?\s*\d{1,4}\b/gi, ' ')
    .replace(/\bE\d{1,4}\b/gi, ' ')
    .replace(/[\[\](){}|:_–—-]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return { season: season ?? null, episode: episode ?? null, part, numbered, base };
}

function sortShowsByEpisode(shows) {
  const decorated = (shows || []).map((s, i) => ({ s, i, p: parseEpisode(s.title, s) }));
  const groupFirst = new Map();
  for (const d of decorated) {
    const key = d.p.numbered ? d.p.base : `__single_${d.i}`;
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

module.exports = { parseEpisode, sortShowsByEpisode, hasEpisodeNumbers };
