'use strict';
/* v10.3 object-storage media offload; v11.4.0: IMAGES ONLY (Cloudflare
 * R2 free tier intended; AWS S3 / any S3-compatible bucket also works).
 * When MEDIA_S3_* is configured, uploaded data-URL IMAGES (logos,
 * banners, avatars, posters, offer/ad images, staff images) are PUT to
 * the bucket and only the public URL is stored in the database.
 * Videos are NEVER sent to R2 — video stays a YouTube/direct link (or
 * the existing small DB upload for overlay/ad clips). PDFs/documents
 * likewise stay out. Tiny (<2KB) generated SVG logos stay inline.
 * When not configured, behaviour is exactly as before (image data URL
 * in DB, served via cached /api/media refs) — R2 env is OPTIONAL.
 * Setup guide: R2-SETUP.md in the project root.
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

const providerOf = (c) => (!configured() ? 'database'
  : /r2\.cloudflarestorage\.com/i.test(c.endpoint) ? 'cloudflare-r2'
    : c.endpoint ? 's3-compatible' : 'aws-s3');
/** Public-safe status (health endpoint): no bucket/keys/hostnames. */
function status() {
  const c = cfg();
  return {
    configured: configured(), provider: providerOf(c),
    imagesOnly: true, maxImageKb: Math.round(maxImageBytes() / 1024),
    publicBaseConfigured: !!c.publicBaseUrl,
    guardActive: !!guardReason(), // v11.4.1 free-tier hard guard
  };
}
/** Admin-only detail (bucket name is fine behind admin auth). */
function adminStatus() {
  const c = cfg();
  return {
    ...status(),
    bucket: configured() ? c.bucket : null,
    region: configured() ? c.region : null,
    endpointConfigured: !!c.endpoint,
    publicBaseUrl: c.publicBaseUrl || null,
    prefix: c.prefix,
    missing: ['MEDIA_S3_BUCKET', 'MEDIA_S3_ACCESS_KEY_ID', 'MEDIA_S3_SECRET_ACCESS_KEY']
      .filter((k) => !String(process.env[k] || '').trim()),
    note: configured()
      ? 'Images upload to the bucket; only the URL is stored in the database. Videos never go to R2.'
      : 'R2 not configured — images stay in the database (fallback). See R2-SETUP.md; env is optional.',
  };
}

const IMAGE_TYPES = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml', 'image/avif',
]);
const isImageType = (ct) => IMAGE_TYPES.has(String(ct || '').split(';')[0].trim().toLowerCase());
/** Per-image cap for bucket uploads (client already compresses to
 * <300KB; overlay/banner images may be up to ~2MB). */
const maxImageBytes = () => {
  const kb = Number(process.env.MEDIA_IMAGE_MAX_KB);
  return (Number.isFinite(kb) && kb >= 50 ? Math.min(kb, 10240) : 2048) * 1024;
};
const EXT = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/avif': 'avif',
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
/* v11.4.1 R2 free-tier guard hooks (wired in index.js to r2Usage):
 * guardCheck() -> reason string when uploads must fall back to the DB;
 * usageHook({key, bytes, ok}) counts every PUT attempt (Class A) and
 * successful object bytes (storage). Both fail soft. */
let guardCheck = null;
let usageHook = null;
const setGuardCheck = (fn) => { guardCheck = fn || null; };
const setUsageHook = (fn) => { usageHook = fn || null; };
const guardReason = () => { try { return guardCheck ? guardCheck() : null; } catch { return null; } };
const noteUsage = (u) => { try { if (usageHook) usageHook(u); } catch { /* never break upload */ } };
const _setFetchForTest = (fn) => { fetchImpl = fn || ((...args) => fetch(...args)); };

/**
 * Upload one IMAGE data URL; returns the public link to store in the DB.
 * v11.4.0 images-only rule: a non-image data URL (video/PDF/doc) is
 * returned UNCHANGED — it is never sent to R2/S3. Also unchanged when
 * storage is not configured (DB fallback), the value is not a data URL,
 * or it is a tiny inline asset (generated SVG logos <2KB).
 * Throws a friendly 502 when configured storage rejects the upload, so
 * we never silently fall back to bloating the database, and 413 when
 * the image is over the cap.
 */
async function maybeStoreDataUrl(value, folder = 'media') {
  if (!configured() || !isDataUrl(value) || value.length <= 2048) return value;
  // v11.4.1 hard guard: near the R2 free-tier storage limit, keep the
  // image in the database instead — site keeps working, R2 stays free.
  if (guardReason()) return value;
  const decoded = decodeDataUrl(value);
  if (!decoded || !decoded.buffer.length) return value;
  if (!isImageType(decoded.contentType)) return value; // video/doc: never R2
  return putImage(decoded, folder);
}

/** Strict variant for admin test-upload + migration: throws on
 * non-image / oversize instead of passing through. `force` uploads
 * even tiny images (health-check probe). */
async function uploadImageDataUrl(value, folder = 'media', { force = false } = {}) {
  if (!configured()) {
    const err = new Error('R2 image storage is not configured yet — set MEDIA_S3_* on the server (see R2-SETUP.md). Images are using the database fallback meanwhile.');
    err.status = 409; err.code = 'r2_not_configured'; throw err;
  }
  const decoded = isDataUrl(value) ? decodeDataUrl(value) : null;
  if (!decoded || !decoded.buffer.length) {
    const err = new Error('That upload is not a readable image data URL');
    err.status = 400; err.code = 'image_required'; throw err;
  }
  if (!isImageType(decoded.contentType)) {
    const err = new Error(`Only images go to R2 (PNG/JPG/WebP/GIF/SVG/AVIF) — "${decoded.contentType}" was rejected. Videos stay as YouTube/direct links.`);
    err.status = 400; err.code = 'r2_images_only'; throw err;
  }
  if (!force && value.length <= 2048) return value;
  const blocked = guardReason();
  if (blocked) {
    const err = new Error(`${blocked} — new R2 uploads are paused by the free-tier guard and images fall back to database storage. See Admin → System health → R2 free-tier guard.`);
    err.status = 409; err.code = 'r2_guard_fallback'; throw err;
  }
  return putImage(decoded, folder);
}

async function putImage(decoded, folder) {
  const max = maxImageBytes();
  if (decoded.buffer.length > max) {
    const err = new Error(`Image is too large (${Math.round(decoded.buffer.length / 1024)}KB) — max ${Math.round(max / 1024)}KB for R2 image storage. Compress it or use an image link.`);
    err.status = 413; err.code = 'image_too_large'; throw err;
  }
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
    noteUsage({ key, bytes: decoded.buffer.length, ok: false });
    const err = new Error(`Image storage upload failed (network): ${e.message}. Check MEDIA_S3_* settings on the server.`);
    err.status = 502; err.code = 'media_storage_failed';
    throw err;
  }
  if (!res.ok) {
    noteUsage({ key, bytes: decoded.buffer.length, ok: false });
    const detail = typeof res.text === 'function' ? String(await res.text().catch(() => '')).slice(0, 200) : '';
    const err = new Error(`Image storage upload failed (HTTP ${res.status}). Check bucket name, region and access keys. ${detail}`.trim());
    err.status = 502; err.code = 'media_storage_failed';
    throw err;
  }
  noteUsage({ key, bytes: decoded.buffer.length, ok: true });
  return publicUrl;
}

/** Deep-walk a record/patch, offloading every big IMAGE data URL.
 * Video/document data URLs pass through untouched (never R2). */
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


/** v11.4.9: SigV4 presigned URL (query auth) for direct browser->R2
 * multipart part PUTs. UNSIGNED-PAYLOAD, host signed only. */
function presignedUrl({ method='PUT', key, query={}, expiresSec=3600, now=new Date() }) {
  const c=cfg(); const isR2=/r2\.cloudflarestorage\.com/i.test(c.endpoint);
  const region=isR2?'auto':c.region;
  const host=c.endpoint?new URL(c.endpoint).host:`${c.bucket}.s3.${region}.amazonaws.com`;
  const uri=c.endpoint?`/${c.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`:`/${key.split('/').map(encodeURIComponent).join('/')}`;
  const amzDate=now.toISOString().replace(/[:-]|\.\d{3}/g,''); const ds=amzDate.slice(0,8);
  const scope=`${ds}/${region}/s3/aws4_request`;
  const q={...query,'X-Amz-Algorithm':'AWS4-HMAC-SHA256','X-Amz-Credential':`${c.accessKeyId}/${scope}`,'X-Amz-Date':amzDate,'X-Amz-Expires':String(Math.min(604800,Math.max(60,expiresSec))),'X-Amz-SignedHeaders':'host'};
  const qs=Object.keys(q).sort().map(k=>`${encodeURIComponent(k)}=${encodeURIComponent(q[k])}`).join('&');
  const canon=[method,uri,qs,`host:${host}\n`,'host','UNSIGNED-PAYLOAD'].join('\n');
  const sts=['AWS4-HMAC-SHA256',amzDate,scope,sha256hex(canon)].join('\n');
  const k=hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`,ds),region),'s3'),'aws4_request');
  const sig=crypto.createHmac('sha256',k).update(sts).digest('hex');
  return `https://${host}${uri}?${qs}&X-Amz-Signature=${sig}`;
}
/** Signed server-side S3/R2 request (multipart create/complete/abort). */
async function signedRequest({ method='POST', key, query={}, body='', contentType='application/xml' }) {
  const c=cfg(); const isR2=/r2\.cloudflarestorage\.com/i.test(c.endpoint);
  const region=isR2?'auto':c.region;
  const host=c.endpoint?new URL(c.endpoint).host:`${c.bucket}.s3.${region}.amazonaws.com`;
  const uri=c.endpoint?`/${c.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`:`/${key.split('/').map(encodeURIComponent).join('/')}`;
  const qs=Object.keys(query).sort().map(k=>`${encodeURIComponent(k)}=${encodeURIComponent(query[k])}`).join('&');
  const now=new Date(); const amzDate=now.toISOString().replace(/[:-]|\.\d{3}/g,''); const ds=amzDate.slice(0,8);
  const payloadHash=sha256hex(body);
  const headers={'content-type':contentType,host,'x-amz-content-sha256':payloadHash,'x-amz-date':amzDate};
  const signed=Object.keys(headers).sort().join(';');
  const canonHeaders=Object.keys(headers).sort().map(h=>`${h}:${headers[h]}\n`).join('');
  const canon=[method,uri,qs,canonHeaders,signed,payloadHash].join('\n');
  const scope=`${ds}/${region}/s3/aws4_request`;
  const sts=['AWS4-HMAC-SHA256',amzDate,scope,sha256hex(canon)].join('\n');
  const k=hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`,ds),region),'s3'),'aws4_request');
  headers.Authorization=`AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${crypto.createHmac('sha256',k).update(sts).digest('hex')}`;
  const res=await fetchImpl(`https://${host}${uri}${qs?`?${qs}`:''}`,{method,headers,body:body||undefined});
  const text=await res.text().catch(()=> '');
  return { ok:res.ok, status:res.status, text, headers:res.headers };
}
const publicUrlFor=(key)=>{const c=cfg();const region=/r2\.cloudflarestorage\.com/i.test(c.endpoint)?'auto':c.region;const base=c.publicBaseUrl||(c.endpoint?`${c.endpoint}/${c.bucket}`:`https://${c.bucket}.s3.${region}.amazonaws.com`);return `${base}/${key}`;};
module.exports = {
  configured, status, adminStatus, maybeStoreDataUrl, uploadImageDataUrl,
  offloadDeep, signedPutRequest, extFor, isImageType, maxImageBytes,
  IMAGE_TYPES, _setFetchForTest, setGuardCheck, setUsageHook, guardReason, cfg, presignedUrl, signedRequest, publicUrlFor,
};
