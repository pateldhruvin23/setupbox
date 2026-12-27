'use strict';
/* v10.3 object-storage media offload (AWS S3 / Cloudflare R2 / any
 * S3-compatible bucket). When MEDIA_S3_* is configured, uploaded data-URL
 * media (logos, avatars, posters, banners, chat/file attachments, overlay
 * GIF/video) is PUT to the bucket and only the public link is stored in
 * the database — media bytes never bloat DB rows or burn DB egress.
 * When not configured, behaviour is exactly as before (data URL in DB,
 * served via cached /api/media refs).
 *
 * No AWS SDK dependency: a single SigV4-signed PUT via global fetch.
 * Works for S3 (virtual-hosted style) and R2 (path style via endpoint).
 *
 * Env (placeholders in .env.example / aws/README.md — never commit real
 * values, never paste them in chat):
 *   MEDIA_S3_BUCKET            bucket name
 *   MEDIA_S3_REGION            e.g. eu-west-2 (R2: auto)
 *   MEDIA_S3_ACCESS_KEY_ID     access key id
 *   MEDIA_S3_SECRET_ACCESS_KEY secret access key
 *   MEDIA_S3_ENDPOINT          optional; R2: https://<account>.r2.cloudflarestorage.com
 *   MEDIA_S3_PUBLIC_BASE_URL   optional; public/CDN base for stored links
 *                              (S3 default: https://<bucket>.s3.<region>.amazonaws.com)
 *   MEDIA_S3_PREFIX            optional key prefix (default setupbox/)
 */
const crypto = require('crypto');
const { isDataUrl, decodeDataUrl } = require('./dbSaver');

const env = () => process.env;
const cfg = () => ({
  bucket: String(env().MEDIA_S3_BUCKET || '').trim(),
  region: String(env().MEDIA_S3_REGION || 'eu-west-2').trim() || 'eu-west-2',
  accessKeyId: String(env().MEDIA_S3_ACCESS_KEY_ID || '').trim(),
  secretAccessKey: String(env().MEDIA_S3_SECRET_ACCESS_KEY || '').trim(),
  endpoint: String(env().MEDIA_S3_ENDPOINT || '').trim().replace(/\/+$/, ''),
  publicBaseUrl: String(env().MEDIA_S3_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, ''),
  prefix: String(env().MEDIA_S3_PREFIX || 'setupbox/').replace(/^\/+/, ''),
});

const configured = () => {
  const c = cfg();
  return !!(c.bucket && c.accessKeyId && c.secretAccessKey);
};

function status() {
  const c = cfg();
  return {
    configured: configured(),
    provider: !configured() ? 'database'
      : /r2\.cloudflarestorage\.com/i.test(c.endpoint) ? 'cloudflare-r2'
        : c.endpoint ? 's3-compatible' : 'aws-s3',
    bucket: configured() ? c.bucket : null,
    region: configured() ? c.region : null,
  };
}

const EXT = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/avif': 'avif',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  'application/pdf': 'pdf', 'text/plain': 'txt',
};
const extFor = (contentType) => EXT[String(contentType || '').split(';')[0].trim().toLowerCase()] || 'bin';

const sha256hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

/** Build a SigV4-signed PUT request (exported for tests). */
function signedPutRequest({ key, body, contentType, now = new Date() }) {
  const c = cfg();
  const isR2 = /r2\.cloudflarestorage\.com/i.test(c.endpoint);
  const region = isR2 ? 'auto' : c.region;
  const host = c.endpoint
    ? new URL(c.endpoint).host
    : `${c.bucket}.s3.${region}.amazonaws.com`;
  // R2 / custom endpoint: path style /<bucket>/<key>. S3 default: /<key>.
  const canonicalUri = c.endpoint
    ? `/${c.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`
    : `/${key.split('/').map(encodeURIComponent).join('/')}`;
  const url = `https://${host}${canonicalUri}`;
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256hex(body);
  const headers = {
    'content-type': contentType,
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  const signedHeaders = Object.keys(headers).sort().join(';');
  const canonicalHeaders = Object.keys(headers).sort()
    .map((h) => `${h}:${String(headers[h]).trim()}\n`).join('');
  const canonicalRequest = ['PUT', canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonicalRequest)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`, dateStamp), region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  headers.Authorization = `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const publicBase = c.publicBaseUrl
    || (c.endpoint ? `${c.endpoint}/${c.bucket}` : `https://${c.bucket}.s3.${region}.amazonaws.com`);
  return { url, headers, publicUrl: `${publicBase}/${key}` };
}

let fetchImpl = (...args) => fetch(...args);
const _setFetchForTest = (fn) => { fetchImpl = fn || ((...args) => fetch(...args)); };

/**
 * Upload one data URL; returns the public link to store in the DB.
 * Returns the value unchanged when storage is not configured, the value is
 * not a data URL, or it is a tiny inline asset (generated SVG logos).
 * Throws a friendly 502 when configured storage rejects the upload, so we
 * never silently fall back to bloating the database.
 */
async function maybeStoreDataUrl(value, folder = 'media') {
  if (!configured() || !isDataUrl(value) || value.length <= 2048) return value;
  const decoded = decodeDataUrl(value);
  if (!decoded || !decoded.buffer.length) return value;
  const c = cfg();
  const hash = sha256hex(decoded.buffer).slice(0, 24);
  const key = `${c.prefix}${folder}/${hash}.${extFor(decoded.contentType)}`;
  const { url, headers, publicUrl } = signedPutRequest({
    key, body: decoded.buffer, contentType: decoded.contentType,
  });
  let res;
  try {
    res = await fetchImpl(url, { method: 'PUT', headers, body: decoded.buffer });
  } catch (e) {
    const err = new Error(`Media storage upload failed (network): ${e.message}. Check MEDIA_S3_* settings on the server.`);
    err.status = 502; err.code = 'media_storage_failed';
    throw err;
  }
  if (!res.ok) {
    const detail = typeof res.text === 'function' ? String(await res.text().catch(() => '')).slice(0, 200) : '';
    const err = new Error(`Media storage upload failed (HTTP ${res.status}). Check bucket name, region and access keys. ${detail}`.trim());
    err.status = 502; err.code = 'media_storage_failed';
    throw err;
  }
  return publicUrl;
}

/** Deep-walk a record/patch, offloading every big data URL. */
async function offloadDeep(value, folder = 'media', seen = new Set()) {
  if (!configured()) return value;
  if (typeof value === 'string') return maybeStoreDataUrl(value, folder);
  if (!value || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) out.push(await offloadDeep(item, folder, seen));
    return out;
  }
  if (value instanceof Date || Buffer.isBuffer(value)) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = await offloadDeep(v, folder, seen);
  return out;
}

module.exports = {
  configured, status, maybeStoreDataUrl, offloadDeep, signedPutRequest,
  extFor, _setFetchForTest,
};
