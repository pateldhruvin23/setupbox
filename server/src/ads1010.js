'use strict';
/** v10.10 strong ads: lifecycle, pacing, viewability, fraud, stats. */
const LIFECYCLE = {
  draft: ['pending_payment', 'rejected'],
  pending_payment: ['pending_approval', 'active', 'rejected', 'draft'],
  pending_approval: ['active', 'rejected', 'paused'],
  active: ['paused', 'completed', 'rejected', 'refund_flagged'],
  paused: ['active', 'completed', 'rejected', 'refund_flagged'],
  completed: ['refund_flagged'],
  rejected: ['draft'],
  refund_flagged: ['paused', 'completed'],
};
const canTransition = (from, to) => from === to || (LIFECYCLE[from] || []).includes(to);
const DAYPARTS = { morning: [6, 12], afternoon: [12, 17], evening: [17, 23], night: [23, 6] };
function daypartOk(dayparts, hour) {
  if (!Array.isArray(dayparts) || !dayparts.length) return true;
  return dayparts.some((d) => {
    const r = DAYPARTS[d]; if (!r) return false;
    return r[0] < r[1] ? (hour >= r[0] && hour < r[1]) : (hour >= r[0] || hour < r[1]);
  });
}
function londonHour(now = new Date()) {
  try {
    return Number(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23',
    }).format(now)) % 24;
  } catch { return now.getUTCHours(); }
}
/** Daily impression cap from explicit cap or daily budget £. */
function dailyCap(ad, rates = {}) {
  if (Number(ad.dailyCapImpressions) > 0) return Math.floor(Number(ad.dailyCapImpressions));
  const budget = Number(ad.dailyBudgetGbp) || 0;
  const per1000 = Number(rates.per1000ImpressionsGbp) || 5;
  if (budget > 0 && per1000 > 0) return Math.max(1, Math.floor((budget / per1000) * 1000));
  return 0; // uncapped
}
/** Pacing: cap for today + optional even spread through the day. */
function pacingOk(ad, todayImpressions, now = new Date(), rates = {}) {
  const cap = dailyCap(ad, rates);
  if (!cap) return { ok: true, cap: 0, today: todayImpressions };
  if (todayImpressions >= cap) return { ok: false, cap, today: todayImpressions, reason: 'daily_cap' };
  if (ad.pacing === 'even') {
    const frac = (londonHour(now) + now.getMinutes() / 60) / 24;
    const allowed = Math.max(10, Math.ceil(cap * Math.min(1, frac + 0.1)));
    if (todayImpressions >= allowed) return { ok: false, cap, today: todayImpressions, allowed, reason: 'pacing_even' };
  }
  return { ok: true, cap, today: todayImpressions };
}
/** Viewable impression: player visible + minimum watch time. */
function viewable(body = {}) {
  const watch = Number(body.watchSec) || 0;
  return body.visible !== false && watch >= 2;
}
/** Fraud dedupe key: one counted click per identity per ad per hour. */
function dedupeKey({ adId, type, userId, deviceId, ip, now = Date.now() }) {
  const who = userId || deviceId || ip || 'anon';
  const bucket = type === 'click' ? Math.floor(now / 3600000)
    : type === 'impression' ? Math.floor(now / 30000) : Math.floor(now / 60000);
  return `${adId}:${type}:${who}:${bucket}`;
}
function isDuplicate(events, key) {
  return (events || []).some((e) => e.dedupeKey === key && e.counted !== false);
}
/** v11.4.9: a YouTube link is its own creative type. Root cause of
 *  "YouTube ad link does not play": it was stored as image/video and
 *  rendered as <img>/<video src="youtube.com/watch…">. */
function youtubeVideoId(url) {
  const m = String(url || '').trim().match(
    /(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/|youtube-nocookie\.com\/embed\/)([A-Za-z0-9_-]{6,20})/i);
  return m ? m[1] : '';
}
function classifyAdMedia(url, declaredType) {
  const u = String(url || '').trim();
  const yt = youtubeVideoId(u);
  if (yt) return { mediaType: 'youtube', youtubeVideoId: yt };
  if (u.startsWith('data:video') || /\.(mp4|webm|mov|m4v|m3u8)(\?|#|$)/i.test(u)) {
    return { mediaType: 'video', youtubeVideoId: '' };
  }
  if (u.startsWith('data:image') || /\.(png|jpe?g|webp|gif|avif|svg)(\?|#|$)/i.test(u)) {
    return { mediaType: 'image', youtubeVideoId: '' };
  }
  return { mediaType: ['image', 'video'].includes(declaredType) ? declaredType : 'image', youtubeVideoId: '' };
}
function validateCreative(ad) {
  const errors = []; const warnings = [];
  const meta = ad.creativeMeta || {};
  const url = String(ad.mediaUrl || '');
  if (!url) errors.push('Ad media is required');
  if (url.startsWith('data:')) {
    const bytes = Math.floor((url.length * 3) / 4);
    if (bytes > 5 * 1024 * 1024) errors.push('Uploaded media must be 5MB or smaller — use a link for bigger video');
  } else if (!/^https:\/\//i.test(url)) {
    errors.push('Media link must start with https://');
  }
  if (Number(meta.sizeBytes) > 5 * 1024 * 1024 && url.startsWith('data:')) {
    errors.push('Media file is over 5MB');
  }
  const dur = Number(meta.durationSec) || 0;
  if (ad.format === 'bumper' && dur > 6.5) errors.push('Bumper ads must be 6 seconds or shorter');
  if (ad.format !== 'bumper' && dur > 60) errors.push('Skippable ads must be 60 seconds or shorter');
  const w = Number(meta.width) || 0; const h = Number(meta.height) || 0;
  if (w && h) {
    const ratio = w / h;
    if (ratio < 0.5 || ratio > 2.6) errors.push('Creative aspect ratio looks wrong for TV — use 16:9 (1280×720)');
    else if (ratio < 1.2 || ratio > 2.2) warnings.push('Best on TV: 16:9 (1280×720). Your creative may be letterboxed.');
    if (w < 640) warnings.push('Low resolution — 1280×720 recommended for TV.');
  }
  /* v11.4.9 image+audio: optional audio upload/link on image ads. */
  const audio = String(ad.audioUrl || '');
  if (audio) {
    if (ad.mediaType !== 'image') errors.push('Audio can only be added to an image ad');
    if (audio.startsWith('data:')) {
      if (!audio.startsWith('data:audio')) errors.push('Audio upload must be an audio file');
      if (Math.floor((audio.length * 3) / 4) > 5 * 1024 * 1024) {
        errors.push('Audio must be 5MB or smaller — use a link for bigger audio');
      }
    } else if (!/^https:\/\//i.test(audio)) {
      errors.push('Audio link must start with https://');
    }
  }
  if (ad.creativeB?.mediaUrl && !/^https:\/\//i.test(ad.creativeB.mediaUrl)
    && !String(ad.creativeB.mediaUrl).startsWith('data:')) {
    errors.push('Creative B media link must start with https://');
  }
  return { ok: !errors.length, errors, warnings };
}
function statsFor(ad, events = []) {
  const ev = events.filter((e) => e.adId === ad.id && e.counted !== false);
  const count = (t, variant) => ev.filter((e) => e.type === t
    && (!variant || (e.variant || 'A') === variant)).length;
  const impressions = count('impression'); const clicks = count('click');
  const skips = count('skip'); const completes = count('complete');
  const paid = Number(ad.paidAmountGbp ?? ad.amountGbp) || 0;
  const byDay = {};
  for (const e of ev) {
    const day = String(e.at || e.createdAt || '').slice(0, 10);
    if (!day) continue;
    byDay[day] = byDay[day] || { day, impressions: 0, clicks: 0, skips: 0, completes: 0 };
    if (e.type === 'impression') byDay[day].impressions += 1;
    if (e.type === 'click') byDay[day].clicks += 1;
    if (e.type === 'skip') byDay[day].skips += 1;
    if (e.type === 'complete') byDay[day].completes += 1;
  }
  const variantStats = (variant) => {
    const i = count('impression', variant); const c = count('click', variant);
    return { variant, impressions: i, clicks: c, ctr: i ? +(100 * c / i).toFixed(2) : 0 };
  };
  const a = variantStats('A'); const b = variantStats('B');
  let abWinner = null;
  if (ad.creativeB?.mediaUrl && a.impressions >= 100 && b.impressions >= 100) {
    abWinner = a.ctr === b.ctr ? null : (a.ctr > b.ctr ? 'A' : 'B');
  }
  return {
    impressions, clicks, skips, completes,
    ctr: impressions ? +(100 * clicks / impressions).toFixed(2) : 0,
    skipRate: impressions ? +(100 * skips / impressions).toFixed(1) : 0,
    viewThroughRate: impressions ? +(100 * completes / impressions).toFixed(1) : 0,
    cpmGbp: impressions ? +(paid / impressions * 1000).toFixed(2) : 0,
    spentGbp: ad.impressions
      ? +Math.min(paid, paid * impressions / ad.impressions).toFixed(2) : paid,
    remainingImpressions: ad.impressions ? Math.max(0, ad.impressions - impressions) : null,
    byDay: Object.values(byDay).sort((x, y) => x.day.localeCompare(y.day)),
    ab: { a, b, winner: abWinner },
  };
}
function invoiceFor(ad, stats) {
  const amount = Number(ad.paidAmountGbp ?? ad.amountGbp) || 0;
  return {
    invoiceNumber: `TLX-AD-${String(ad.id).slice(-8).toUpperCase()}`,
    issuedAt: ad.paidAt || ad.createdAt || new Date().toISOString(),
    business: ad.business, contactName: ad.contactName, contactEmail: ad.contactEmail,
    title: ad.title, status: ad.status, paymentStatus: ad.paymentStatus,
    amountGbp: amount, bypassedAmountGbp: ad.bypassedAmountGbp ?? null,
    creditNote: ad.creditNote || null,
    impressionsBooked: ad.impressions || 0, days: ad.days || null,
    startsAt: ad.startsAt, endsAt: ad.endsAt,
    stats: stats || null,
    note: ad.paymentStatus === 'paid_bypass'
      ? 'Payment bypassed by admin — £0 charged. This is a receipt of activation, not a tax invoice.'
      : 'Receipt for Telnexa advertising. Keep for your records.',
  };
}
function csvFor(ad, stats) {
  const esc = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
  const lines = [
    ['campaign', 'business', 'status', 'day', 'impressions', 'clicks', 'skips', 'completes', 'ctr_pct'].join(','),
  ];
  for (const d of stats.byDay) {
    lines.push([esc(ad.title), esc(ad.business), ad.status, d.day, d.impressions,
      d.clicks, d.skips, d.completes,
      d.impressions ? (100 * d.clicks / d.impressions).toFixed(2) : 0].join(','));
  }
  lines.push([esc(ad.title), esc(ad.business), ad.status, 'TOTAL', stats.impressions,
    stats.clicks, stats.skips, stats.completes, stats.ctr].join(','));
  return lines.join('\n');
}
function completionCheck(ad, stats, now = Date.now()) {
  if (ad.status !== 'active') return null;
  if (ad.endsAt && new Date(ad.endsAt).getTime() < now) return 'completed';
  if (ad.impressions && stats.impressions >= ad.impressions) return 'completed';
  return null;
}
/**
 * Pre-roll sequencing: main video must not load/play behind the ad.
 * Premium = instant start. Free = ad first (finish, or skip after the
 * skippable point), then main video rejoins live edge / resume point.
 */
function prerollGate({ premium = false, adDone = false, hasShow = true, playing = true } = {}) {
  if (!hasShow || !playing) return { gate: false, startMain: false, reason: 'nothing_to_play' };
  if (premium) return { gate: false, startMain: true, reason: 'premium_ad_free' };
  if (!adDone) return { gate: true, startMain: false, reason: 'ad_first' };
  return { gate: false, startMain: true, reason: 'ad_complete' };
}
function adCountdown({ format, elapsedSec = 0, skipAfterSec = 5, durationSec } = {}) {
  const dur = durationSec || (format === 'bumper' ? 6 : 30);
  const remaining = Math.max(0, Math.ceil(dur - elapsedSec));
  const skippable = format !== 'bumper' && elapsedSec >= skipAfterSec;
  return { remaining, skippable,
    skipInSec: format === 'bumper' ? null : Math.max(0, Math.ceil(skipAfterSec - elapsedSec)),
    message: `Your video will start after ad · ${remaining}s` };
}
module.exports = {
  prerollGate, adCountdown,
  LIFECYCLE, canTransition, DAYPARTS, daypartOk, londonHour, dailyCap,
  pacingOk, viewable, dedupeKey, isDuplicate, validateCreative,
  statsFor, invoiceFor, csvFor, completionCheck, youtubeVideoId, classifyAdMedia,
};
