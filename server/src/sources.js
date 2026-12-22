'use strict';
/**
 * Custom (non-YouTube) video source detection + validation (pure,
 * unit-testable). Legitimate sources only: a direct media file / HLS
 * playlist the user has rights to play, or an embed/player page URL
 * they choose to frame. Nothing is scraped or proxied server-side;
 * the TV browser plays source_url directly, so CORS (for mp4/webm/hls
 * fetched by the player), mixed-content (http on an https page) and
 * embed framing (X-Frame-Options / CSP frame-ancestors) are decided
 * by the source host and handled client-side.
 *
 * Canonical source types: youtube | mp4 | webm | hls | embed.
 * Detection (no explicit type):
 *   YouTube URL / bare 11-char id      -> youtube
 *   .mp4 / .m4v path                  -> mp4
 *   .webm path                         -> webm
 *   .m3u8 path                         -> hls
 *   http(s) URL with a clearly-embed   -> embed
 *     path (/embed/..., /player/...,
 *     player.<host>/...)
 *   any other http(s) URL              -> unsupported (400): the caller
 *     must pass source_type:'embed' explicitly to frame it, so a
 *     random web page is never silently treated as a player.
 * An explicit type is validated loosely: embed overrides anything
 * http(s); mp4/webm/hls accept extension-less (e.g. signed CDN) URLs
 * but reject a URL whose extension clearly means a different type;
 * youtube requires a YouTube URL/id.
 * Only http/https URLs are accepted — javascript:, data:, file:,
 * blob:, ftp:, protocol-relative and relative URLs are rejected.
 */
const { youtubeId } = require('./youtube');

const SOURCE_TYPES = ['youtube', 'mp4', 'webm', 'hls', 'embed'];
const MEDIA_TYPES = ['show', 'movie', 'episode'];
const MAX_SOURCE_URL_LENGTH = 4096;

const TYPE_ALIASES = {
  youtube: 'youtube', yt: 'youtube',
  mp4: 'mp4', m4v: 'mp4', 'video/mp4': 'mp4',
  webm: 'webm', 'video/webm': 'webm',
  hls: 'hls', m3u8: 'hls',
  'application/x-mpegurl': 'hls', 'application/vnd.apple.mpegurl': 'hls',
  embed: 'embed', iframe: 'embed',
};

/** Normalise a client-supplied source_type; null if absent, undefined if invalid. */
function normalizeSourceType(value) {
  if (value === undefined || value === null || value === '') return null;
  return TYPE_ALIASES[String(value).trim().toLowerCase()] || undefined;
}

/** Normalise media_type; null if absent, undefined if invalid. */
function normalizeMediaType(value) {
  if (value === undefined || value === null || value === '') return null;
  const v = String(value).trim().toLowerCase();
  return MEDIA_TYPES.includes(v) ? v : undefined;
}

const sourceError = (message, code = 'unsupported_source') =>
  Object.assign(new Error(message), { status: 400, code });

/** Parse + validate an http(s) URL. Throws a 400-coded Error otherwise. */
function parseHttpUrl(value, label = 'Source URL') {
  const raw = String(value ?? '').trim();
  if (!raw) throw sourceError(`${label} is required`, 'invalid_source_url');
  if (raw.length > MAX_SOURCE_URL_LENGTH) {
    throw sourceError(`${label} is too long (max ${MAX_SOURCE_URL_LENGTH} characters)`, 'invalid_source_url');
  }
  if (/[\s\x00-\x1f\x7f]/.test(raw)) {
    throw sourceError(`${label} must be a valid http(s) URL without spaces`, 'invalid_source_url');
  }
  let url;
  try { url = new URL(raw); } catch {
    throw sourceError(
      `${label} must be a full http(s) URL (e.g. https://example.com/video.mp4)`,
      'invalid_source_url',
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw sourceError(
      `Unsupported source URL scheme "${url.protocol}" — only http:// and https:// video sources are allowed`,
      'invalid_source_url',
    );
  }
  if (!url.hostname) throw sourceError(`${label} must include a host`, 'invalid_source_url');
  if (url.username || url.password) {
    throw sourceError(`${label} must not contain a username/password`, 'invalid_source_url');
  }
  return url;
}

/** Media type implied by a URL path extension, or null. Query/hash ignored. */
function extensionType(pathname) {
  const p = String(pathname || '').toLowerCase();
  if (/\.(mp4|m4v)$/.test(p)) return 'mp4';
  if (/\.webm$/.test(p)) return 'webm';
  if (/\.m3u8$/.test(p)) return 'hls';
  return null;
}

/** Clearly-an-embed-player URL (path segment embed/player, or player.* host). */
function looksLikeEmbed(url) {
  if (/^player\./i.test(url.hostname)) return true;
  return /(^|\/)(embed|player)(\/|$)/i.test(url.pathname);
}

/**
 * Detect the source type of a URL/id, honouring an explicit type when
 * given. Returns a canonical type, or null when unsupported/invalid
 * (use resolveShowSource for the user-facing error message).
 */
function detectSourceType(input, explicitType) {
  const explicit = normalizeSourceType(explicitType);
  if (explicit === undefined) return null;
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  if (youtubeId(raw)) {
    // A YouTube URL/id is youtube, unless embed framing was asked for.
    return explicit === 'embed' ? 'embed' : explicit && explicit !== 'youtube' ? null : 'youtube';
  }
  let url;
  try { url = parseHttpUrl(raw); } catch { return null; }
  const byExt = extensionType(url.pathname);
  if (explicit === 'embed') return 'embed';
  if (explicit === 'youtube') return null;
  if (explicit) return byExt && byExt !== explicit ? null : explicit;
  if (byExt) return byExt;
  if (looksLikeEmbed(url)) return 'embed';
  return null;
}

/**
 * Resolve show source fields into canonical store fields:
 *   { sourceType, sourceUrl, youtubeVideoId, youtubeUrl }
 * YouTube shows keep sourceUrl '' (youtubeUrl holds the watch URL);
 * custom shows keep youtubeVideoId/youtubeUrl ''.
 * Input keys (all optional): sourceType, sourceUrl, youtubeVideoId,
 * youtubeUrl, url (generic paste field: YouTube or direct media).
 * Throws a 400-coded Error with a clear message on anything invalid.
 */
function resolveShowSource(input = {}) {
  const explicit = normalizeSourceType(input.sourceType);
  if (explicit === undefined) {
    throw sourceError(
      `source_type must be one of ${SOURCE_TYPES.join(', ')}`,
      'invalid_source_type',
    );
  }
  const sourceUrlRaw = String(input.sourceUrl ?? '').trim();
  const genericRaw = String(input.url ?? '').trim();
  const youtubeRaw = String(input.youtubeUrl ?? '').trim()
    || String(input.youtubeVideoId ?? '').trim();

  // Candidate in priority order: explicit source_url, generic url,
  // then the legacy YouTube fields.
  const candidate = sourceUrlRaw || genericRaw || youtubeRaw;
  if (!candidate) {
    throw sourceError(
      'Paste a YouTube URL/id, a direct .mp4/.webm/.m3u8 URL, or an embed URL with source_type "embed"',
      'invalid_source_url',
    );
  }

  const ytId = youtubeId(candidate) || (youtubeRaw ? youtubeId(youtubeRaw) : null);
  if (ytId && youtubeId(candidate)) {
    if (explicit && explicit !== 'youtube' && explicit !== 'embed') {
      throw sourceError(
        `That is a YouTube URL, so source_type cannot be "${explicit}" — use "youtube" (or "embed" to frame the player)`,
        'source_type_mismatch',
      );
    }
    if (explicit === 'embed') {
      // Frame the YouTube embed player (normalise watch/short URLs).
      const embedUrl = /^https?:\/\//i.test(candidate) && /\/embed\//i.test(candidate)
        ? parseHttpUrl(candidate).toString()
        : `https://www.youtube.com/embed/${ytId}`;
      return { sourceType: 'embed', sourceUrl: embedUrl, youtubeVideoId: '', youtubeUrl: '' };
    }
    return {
      sourceType: 'youtube', sourceUrl: '', youtubeVideoId: ytId,
      youtubeUrl: `https://www.youtube.com/watch?v=${ytId}`,
    };
  }
  if (explicit === 'youtube') {
    throw sourceError('source_type "youtube" needs a valid YouTube URL or video id', 'invalid_source_url');
  }
  // A legacy youtube field that is not a YouTube URL/id at all.
  if (!sourceUrlRaw && !genericRaw && youtubeRaw && !ytId) {
    throw sourceError('Paste a valid YouTube URL or video id', 'invalid_source_url');
  }

  const url = parseHttpUrl(candidate);
  const byExt = extensionType(url.pathname);
  if (explicit === 'embed') {
    return { sourceType: 'embed', sourceUrl: url.toString(), youtubeVideoId: '', youtubeUrl: '' };
  }
  if (explicit) { // mp4 | webm | hls
    if (byExt && byExt !== explicit) {
      throw sourceError(
        `That URL looks like ${byExt} (.${byExt === 'hls' ? 'm3u8' : byExt}), not ${explicit} — fix source_type or the URL`,
        'source_type_mismatch',
      );
    }
    return { sourceType: explicit, sourceUrl: url.toString(), youtubeVideoId: '', youtubeUrl: '' };
  }
  if (byExt) {
    return { sourceType: byExt, sourceUrl: url.toString(), youtubeVideoId: '', youtubeUrl: '' };
  }
  if (looksLikeEmbed(url)) {
    return { sourceType: 'embed', sourceUrl: url.toString(), youtubeVideoId: '', youtubeUrl: '' };
  }
  throw sourceError(
    'Unsupported video source — use a YouTube URL, a direct .mp4/.m4v, .webm or .m3u8 (HLS) URL, '
    + 'or set source_type to "embed" if this is an embed/player page you have rights to frame',
  );
}

/** Friendly default title from a source URL (file name / host), or ''. */
function titleFromSourceUrl(sourceUrl) {
  try {
    const url = new URL(String(sourceUrl || ''));
    const base = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '')
      .replace(/\.(mp4|m4v|webm|m3u8)$/i, '')
      .replace(/[-_]+/g, ' ')
      .trim();
    if (base && !/^(embed|player|watch|video)$/i.test(base)) return base.slice(0, 300);
    return url.hostname.replace(/^www\./, '');
  } catch { return ''; }
}

module.exports = {
  SOURCE_TYPES, MEDIA_TYPES, MAX_SOURCE_URL_LENGTH,
  normalizeSourceType, normalizeMediaType,
  parseHttpUrl, extensionType, looksLikeEmbed,
  detectSourceType, resolveShowSource, titleFromSourceUrl,
};
