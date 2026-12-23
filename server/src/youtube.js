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

/**
 * Parse a YouTube channel reference into { kind, value } or null:
 *  - youtube.com/channel/UC...  or bare UC...        -> { kind:'id', value:'UC...' }
 *  - youtube.com/@handle, bare @handle, or bare handle -> { kind:'handle', value:'@handle' }
 *  - youtube.com/user/name                           -> { kind:'username', value:'name' }
 *  - youtube.com/c/name                              -> { kind:'custom', value:'name' }
 * Handles/names may contain letters, digits, '.', '_' and '-'.
 */
function parseChannelInput(input = '') {
  let s = String(input || '').trim();
  if (!s) return null;
  // Bare forms.
  if (/^UC[\w-]{22}$/.test(s)) return { kind: 'id', value: s };
  if (/^@[\w.-]{3,30}$/.test(s)) return { kind: 'handle', value: s };
  // Bare handle without the @ (e.g. "MrBeast"). Must start with a
  // letter/digit so stray punctuation is rejected as invalid input.
  if (/^[A-Za-z0-9][\w.-]{2,29}$/.test(s)) return { kind: 'handle', value: `@${s}` };
  // Strip scheme + host (www./m./music. youtube.com, youtube-nocookie.com).
  s = s.replace(/^https?:\/\//i, '').replace(/^(www\.|m\.|music\.)?youtube(-nocookie)?\.com/i, '');
  if (!s.startsWith('/')) return null;
  const path = s.split(/[?#]/)[0].replace(/\/+$/, '');
  let m; // optional sub-paths like /@handle/videos, /channel/UC.../about
  if ((m = /^\/channel\/(UC[\w-]{22})(?:\/.*)?$/.exec(path))) return { kind: 'id', value: m[1] };
  if ((m = /^\/(@[\w.-]{3,30})(?:\/.*)?$/.exec(path))) return { kind: 'handle', value: m[1] };
  if ((m = /^\/user\/([\w.-]{1,60})(?:\/.*)?$/.exec(path))) return { kind: 'username', value: m[1] };
  if ((m = /^\/c\/([\w.-]{1,60})(?:\/.*)?$/.exec(path))) return { kind: 'custom', value: m[1] };
  return null;
}

module.exports = { youtubeId, parsePlaylistId, parseIsoDuration, parseChannelInput };
