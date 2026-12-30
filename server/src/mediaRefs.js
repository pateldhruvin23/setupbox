'use strict';
/* v10.2 egress saver: big data-URL media is replaced in API payloads by a
 * cached /api/media/... reference. The browser/CDN caches the bytes once
 * (ETag + versioned URL) instead of re-downloading megabytes of base64 in
 * every channels/guide/store/users list response (Neon egress quota). */
const crypto = require('crypto');
const { isDataUrl } = require('./dbSaver');

const base = () => String(
  process.env.PUBLIC_API_URL || process.env.RENDER_EXTERNAL_URL || '',
).replace(/\/$/, '');

const versionOf = (value) => crypto.createHash('sha1')
  .update(String(value.length)).update(String(value).slice(0, 4096))
  .digest('hex').slice(0, 10);

/** value -> media reference when it is a big data URL, else unchanged. */
function ref(value, path) {
  if (!isDataUrl(value) || value.length <= 2048) return value || '';
  return `${base()}${path}?v=${versionOf(value)}`;
}

const channelLogo = (ch) => ref(ch?.logoUrl || ch?.logo_url || '',
  `/api/media/channel/${encodeURIComponent(ch?.id || '')}/logo`);
const channelOverlay = (ch, mediaUrl) => ref(mediaUrl || '',
  `/api/media/channel/${encodeURIComponent(ch?.id || '')}/overlay`);
const userAvatar = (u) => ref(u?.avatarUrl || u?.avatar_url || '',
  `/api/media/user/${encodeURIComponent(u?.id || '')}/avatar`);
const showPoster = (s) => ref(s?.posterUrl || s?.poster_url || '',
  `/api/media/show/${encodeURIComponent(s?.id || '')}/poster`);
const showSource = (s) => ref(s?.sourceUrl || s?.source_url || '',
  `/api/media/show/${encodeURIComponent(s?.id || '')}/source`);

/* Generic JSON-record media (banners/offers public; staff chat/files are
 * signed so the reference alone is not a guessable public link). */
const SIGN_SECRET = () => process.env.JWT_SECRET || 'dev-only-change-me';
const sign = (collection, id, field) => crypto.createHmac('sha256', SIGN_SECRET())
  .update(`${collection}:${id}:${field}`).digest('hex').slice(0, 24);
const verifySign = (collection, id, field, token) => !!token
  && crypto.timingSafeEqual(
    Buffer.from(sign(collection, id, field).padEnd(24, '0').slice(0, 24)),
    Buffer.from(String(token).padEnd(24, '0').slice(0, 24)),
  ) && sign(collection, id, field) === token;

const PUBLIC_COLLECTIONS = new Set(['banners']);
function genericRef(collection, row, field, value) {
  if (!isDataUrl(value) || value.length <= 2048) return value || '';
  const path = `/api/media/generic/${collection}/${encodeURIComponent(row?.id || '')}/${encodeURIComponent(field)}`;
  const signed = PUBLIC_COLLECTIONS.has(collection)
    ? '' : `&t=${sign(collection, row?.id || '', field)}`;
  return `${base()}${path}?v=${versionOf(value)}${signed}`;
}

/** Strip big data-URLs from a generic row, leaving media references. */
function stripRow(collection, row) {
  if (!row || typeof row !== 'object') return row;
  const walk = (v, fieldPath) => {
    if (Array.isArray(v)) return v.map((x, i) => walk(x, `${fieldPath}.${i}`));
    if (v instanceof Date) return v.toISOString();
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v)
        .map(([k, x]) => [k, walk(x, fieldPath ? `${fieldPath}.${k}` : k)]));
    }
    if (isDataUrl(v) && v.length > 2048) return genericRef(collection, row, fieldPath, v);
    return v;
  };
  return walk(row, '');
}

module.exports = {
  ref, channelLogo, channelOverlay, userAvatar, showPoster, showSource,
  genericRef, stripRow, sign, verifySign, PUBLIC_COLLECTIONS, versionOf,
};
