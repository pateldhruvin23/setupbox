'use strict';
/** YouTube URL/id parsing helpers (pure, unit-testable). */

/** Extract a YouTube video id from a URL or bare id. Works with no API key. */
function youtubeId(input = '') {
  const s = String(input).trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  const m = s.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/);
  return m ? m[1] : null;
}

/**
 * Extract a playlist id from a playlist/watch URL (list=...) or a bare
 * playlist id (PL... / UU... / OL... etc.). Returns null if none found.
 */
function parsePlaylistId(input = '') {
  const s = String(input).trim();
  if (!s) return null;
  const fromUrl = s.match(/[?&]list=([\w-]+)/);
  if (fromUrl) return fromUrl[1];
  if (/^(PL|UU|OL|LL|FL|RD)[\w-]{10,}$/.test(s)) return s;
  return null;
}

/** ISO-8601 duration from the YouTube API ("PT1H2M3S") -> seconds, or null. */
function parseIsoDuration(value) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(String(value || '').trim());
  if (!m || (m[1] === undefined && m[2] === undefined && m[3] === undefined && m[4] === undefined)) return null;
  const sec = Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600
    + Number(m[3] || 0) * 60 + Math.round(Number(m[4] || 0));
  return sec > 0 ? sec : null;
}

module.exports = { youtubeId, parsePlaylistId, parseIsoDuration };
