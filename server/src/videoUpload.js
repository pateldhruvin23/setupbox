'use strict';
/* v11.4.9 device video upload: chunked/resumable direct browser->R2
 * multipart (presigned part PUTs, never through Lightsail, never DB).
 * UI/validation allow up to 50GB per file; storage reality is surfaced
 * (R2 free tier 10GB total, paid ~$0.015/GB-month) and the existing
 * 70/85/95% guard blocks gracefully. No R2 -> clear setup message. */
const crypto = require('crypto');
const mediaStorage = require('./mediaStorage');

const MAX_BYTES = 50 * 1024 * 1024 * 1024; // 50GB per file (Dhruvin ask)
const PART_SIZE = 16 * 1024 * 1024; // 16MB parts: phone-friendly resume
const VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v', 'video/ogg']);
const EXT = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-m4v': 'm4v', 'video/ogg': 'ogv' };

function planChunks(size, partSize = PART_SIZE) {
  const total = Math.max(0, Math.floor(Number(size) || 0));
  const ps = Math.max(5 * 1024 * 1024, Math.floor(partSize) || PART_SIZE);
  const count = total ? Math.ceil(total / ps) : 0;
  return { size: total, partSize: ps, partCount: count,
    parts: Array.from({ length: count }, (_, i) => ({
      partNumber: i + 1, start: i * ps, end: Math.min(total, (i + 1) * ps),
      bytes: Math.min(total, (i + 1) * ps) - i * ps })) };
}
/** Resume: given completed part numbers, which still need uploading. */
function missingParts(plan, donePartNumbers) {
  const done = new Set((donePartNumbers || []).map(Number));
  return plan.parts.filter((p) => !done.has(p.partNumber));
}
function validateUpload({ fileName, size, contentType }) {
  const bytes = Math.floor(Number(size) || 0);
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  const ext = String(fileName || '').split('.').pop().toLowerCase();
  const extOk = ['mp4', 'webm', 'mov', 'm4v', 'ogv'].includes(ext);
  if (!bytes) return { error: 'That file looks empty.' };
  if (bytes > MAX_BYTES) return { error: `File is too large — max 50GB per upload (this is ${(bytes / 1073741824).toFixed(1)}GB).` };
  if (!VIDEO_TYPES.has(type) && !extOk) return { error: 'Only video files (MP4, WebM, MOV, M4V) can be uploaded. MKV/AVI need converting to MP4 first.' };
  return { size: bytes, contentType: VIDEO_TYPES.has(type) ? type : (ext === 'webm' ? 'video/webm' : 'video/mp4'),
    ext: EXT[type] || ext || 'mp4' };
}
const fmtGb = (b) => `${(Number(b || 0) / 1073741824).toFixed(2)}GB`;
function statusPayload() {
  const configured = mediaStorage.configured();
  const guard = mediaStorage.guardReason();
  return { configured, guardBlocked: !!guard, guardReason: guard || null,
    maxBytes: MAX_BYTES, partSize: PART_SIZE,
    storageNote: configured
      ? 'Uploads go straight from your device to Cloudflare R2 storage. R2 free tier is 10GB total; bigger libraries are paid storage (~$0.015 per GB per month). The free-tier guard pauses uploads near the limit instead of crashing.'
      : 'Device upload needs Cloudflare R2 storage set up on the server first (MEDIA_S3_* env, see R2-SETUP.md). Until then, add videos by YouTube / MP4 / HLS link — nothing is stored in the database.' };
}

function createVideoUpload({ app, store, auth, wrap, fail, requireChannelRole }) {
  const own = async (req) => {
    const s = await store.v8Get('video_uploads', req.params.id);
    if (!s || s.ownerId !== req.user.id) throw fail(404, 'Upload session not found');
    return s;
  };
  app.get('/api/studio/video-upload/status', auth, wrap(async (req, res) => {
    res.json(statusPayload());
  }));
  app.post('/api/studio/video-upload/init', auth, wrap(async (req, res) => {
    const v = validateUpload(req.body || {});
    if (v.error) throw fail(400, v.error);
    const st = statusPayload();
    if (!st.configured) throw fail(409, st.storageNote, 'r2_not_configured');
    if (st.guardBlocked) throw fail(409, `${st.guardReason} — uploads are paused by the storage guard. Free up space or upgrade R2, then resume.`, 'r2_guard');
    if (req.body.channelId && requireChannelRole) {
      await requireChannelRole(req.user.id, req.body.channelId, 'editor');
    }
    const plan = planChunks(v.size);
    const key = `${mediaStorage.cfg().prefix}videos/${req.user.id}/${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${v.ext}`;
    const created = await mediaStorage.signedRequest({ method: 'POST', key, query: { uploads: '' } });
    const uploadId = (created.text.match(/<UploadId>([^<]+)<\/UploadId>/) || [])[1];
    if (!created.ok || !uploadId) {
      throw fail(502, `Storage refused to start the upload (HTTP ${created.status}). R2 endpoint/token may need fixing — see R2-SETUP.md. Your file was not uploaded.`, 'r2_upload_failed');
    }
    const session = await store.v8Create('video_uploads', {
      ownerId: req.user.id, key, uploadId, fileName: String(req.body.fileName || 'video').slice(0, 200),
      size: v.size, contentType: v.contentType, partSize: plan.partSize, partCount: plan.partCount,
      channelId: req.body.channelId || null, title: String(req.body.title || '').slice(0, 200),
      status: 'uploading', parts: [],
    });
    res.json({ sessionId: session.id, partSize: plan.partSize, partCount: plan.partCount,
      maxBytes: MAX_BYTES, sizeLabel: fmtGb(v.size), storageNote: st.storageNote });
  }));
  app.post('/api/studio/video-upload/:id/part-url', auth, wrap(async (req, res) => {
    const s = await own(req);
    const partNumber = Math.floor(Number(req.body?.partNumber) || 0);
    if (partNumber < 1 || partNumber > s.partCount) throw fail(400, 'Bad part number');
    res.json({ url: mediaStorage.presignedUrl({ method: 'PUT', key: s.key,
      query: { partNumber: String(partNumber), uploadId: s.uploadId }, expiresSec: 3600 }) });
  }));
  app.post('/api/studio/video-upload/:id/complete', auth, wrap(async (req, res) => {
    const s = await own(req);
    const parts = (Array.isArray(req.body?.parts) ? req.body.parts : [])
      .map((p) => ({ partNumber: Math.floor(Number(p.partNumber)), etag: String(p.etag || '').replace(/"/g, '') }))
      .filter((p) => p.partNumber >= 1 && p.etag).sort((a, b) => a.partNumber - b.partNumber);
    if (parts.length !== s.partCount) throw fail(400, `Upload incomplete: ${parts.length}/${s.partCount} parts received. Resume the upload to finish the missing parts.`);
    const xml = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>"${p.etag}"</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
    const done = await mediaStorage.signedRequest({ method: 'POST', key: s.key, query: { uploadId: s.uploadId }, body: xml });
    if (!done.ok || /<Error>/.test(done.text)) throw fail(502, `Storage could not finish the upload (HTTP ${done.status}). Resume and try complete again.`, 'r2_complete_failed');
    const publicUrl = mediaStorage.publicUrlFor(s.key);
    await store.v8Update('video_uploads', s.id, { status: 'complete', parts, publicUrl });
    res.json({ publicUrl, sourceType: s.contentType === 'video/webm' ? 'webm' : 'mp4',
      size: s.size, sizeLabel: fmtGb(s.size) });
  }));
  app.post('/api/studio/video-upload/:id/abort', auth, wrap(async (req, res) => {
    const s = await own(req);
    await mediaStorage.signedRequest({ method: 'DELETE', key: s.key, query: { uploadId: s.uploadId } }).catch(() => null);
    await store.v8Update('video_uploads', s.id, { status: 'aborted' });
    res.json({ ok: true });
  }));
  return {};
}
module.exports = { createVideoUpload, planChunks, missingParts, validateUpload, statusPayload, MAX_BYTES, PART_SIZE };
