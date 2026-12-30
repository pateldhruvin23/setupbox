'use strict';
/* v11.4.0 Admin "Move existing DB images to R2" batch.
 * - Images only: data:image/* over the tiny-inline threshold moves to
 *   the bucket and the field becomes the public URL. Video/document
 *   data URLs are counted as skipped and left exactly as they are.
 * - Idempotent: already-moved fields are URLs, so a re-run moves 0.
 *   Object keys are content hashes, so re-uploading is a no-op PUT.
 * - Interrupt-safe: each record is written back right after its own
 *   images upload; stopping mid-batch loses nothing already moved,
 *   and a failed image keeps its original DB value.
 * - Bounded: at most maxImages per run; report says if more remain. */
const mediaStorage = require('./mediaStorage');
const { isDataUrl, decodeDataUrl } = require('./dbSaver');

const TINY = 2048;
// Generic collections that can hold offer/banner/staff images.
const V8_IMAGE_COLLECTIONS = [
  'banners', 'global_settings', 'staff_files', 'staff_messages',
  'ad_campaigns', 'takeovers', 'channel_trailers', 'kb_articles',
];
// Never walk these keys: video/subtitle sources stay links/DB by design.
const SKIP_KEYS = new Set(['sourceUrl', 'subtitleUrl', 'youtubeUrl', 'passwordHash', 'accessPinHash']);

async function transformValue(value, folder, report, budget) {
  if (typeof value === 'string') {
    if (!isDataUrl(value)) return value;
    const decoded = decodeDataUrl(value);
    if (!decoded || !mediaStorage.isImageType(decoded.contentType)) {
      report.skippedNonImage += 1; return value;
    }
    if (value.length <= TINY) { report.skippedTiny += 1; return value; }
    if (budget.left <= 0) { report.remaining += 1; return value; }
    budget.left -= 1;
    try {
      const url = await mediaStorage.uploadImageDataUrl(value, folder);
      if (url !== value) { report.moved += 1; report.bytesMoved += decoded.buffer.length; }
      return url;
    } catch (e) {
      report.failed += 1;
      if (report.errors.length < 5) report.errors.push(e.message);
      return value; // keep original; re-run can retry
    }
  }
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) out.push(await transformValue(item, folder, report, budget));
    return out;
  }
  if (value && typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SKIP_KEYS.has(k) ? v : await transformValue(v, folder, report, budget);
    }
    return out;
  }
  return value;
}

async function migrateRecord(record, folder, report, budget, save) {
  if (!record) return;
  report.scanned += 1;
  const next = await transformValue(record, folder, report, budget);
  const patch = {};
  for (const k of Object.keys(next)) {
    if (JSON.stringify(next[k]) !== JSON.stringify(record[k])) patch[k] = next[k];
  }
  if (Object.keys(patch).length) {
    await save(record.id, patch);
    report.recordsUpdated += 1;
  }
}

async function migrateDbImagesToR2(store, { maxImages = 1000 } = {}) {
  if (!mediaStorage.configured()) {
    const err = new Error('R2 image storage is not configured yet — set MEDIA_S3_* on the server first (see R2-SETUP.md). Nothing was moved.');
    err.status = 409; err.code = 'r2_not_configured'; throw err;
  }
  const report = {
    scanned: 0, recordsUpdated: 0, moved: 0, bytesMoved: 0,
    skippedNonImage: 0, skippedTiny: 0, failed: 0, remaining: 0, errors: [],
    byArea: {},
  };
  const budget = { left: Math.max(1, Math.min(5000, Number(maxImages) || 1000)) };
  const area = async (name, records, folder, save) => {
    const before = { ...report };
    for (const r of records || []) await migrateRecord(r, folder, report, budget, save);
    report.byArea[name] = {
      scanned: report.scanned - before.scanned,
      moved: report.moved - before.moved,
      recordsUpdated: report.recordsUpdated - before.recordsUpdated,
    };
  };
  await area('users', await store.listAllUsers('', 10000), 'avatars',
    (id, patch) => store.updateUser(id, patch));
  await area('channels', await store.listAllChannels(''), 'channels',
    (id, patch) => store.updateChannel(id, patch));
  await area('shows', await store.listAllShows(), 'shows',
    (id, patch) => store.updateShow(id, patch));
  for (const coll of V8_IMAGE_COLLECTIONS) {
    const rows = await store.v8List(coll).catch(() => []);
    await area(coll, rows, coll === 'banners' ? 'banners' : 'staff',
      (id, patch) => store.v8Update(coll, id, patch));
  }
  report.done = report.remaining === 0;
  report.message = report.moved
    ? `Moved ${report.moved} image(s) (${Math.round(report.bytesMoved / 1024)}KB) to R2 across ${report.recordsUpdated} record(s).`
      + (report.remaining ? ` ${report.remaining} image(s) remain — run again to continue.` : '')
      + (report.failed ? ` ${report.failed} failed and kept in the database — check the errors and re-run.` : '')
    : (report.failed
      ? `No images moved; ${report.failed} failed — check R2 settings and re-run.`
      : 'Nothing to move — no database images found (already on R2, links, or tiny inline logos).');
  return report;
}

module.exports = { migrateDbImagesToR2, V8_IMAGE_COLLECTIONS };
