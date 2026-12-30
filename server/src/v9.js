'use strict';
/**
 * v9 pure logic (unit-tested, no DB/HTTP): premium + promo codes,
 * employee profile, leave, rota, payroll, onboarding, knowledge base,
 * meetings, staff files, homepage offers, proof attachments, the
 * stale-clock-out fix, and face-descriptor matching for clock in/out.
 *
 * Face privacy: only the 128-number descriptor vector produced in the
 * browser by face-api.js is stored server-side — never a raw photo.
 */
const tz = require('./timezone');
const v1146 = require('./v1146');

const clean = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const clampNum = (v, min, max, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};
const err = (status, message, code) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

/* ---------------- premium ---------------- */
const metaOf = (u) => (u?.staffMeta && typeof u.staffMeta === 'object' ? u.staffMeta : {});

/** Premium state from user meta. `until` in the future = active. */
function premiumStatus(user, now = new Date()) {
  const p = metaOf(user).premium || {};
  const until = p.until ? new Date(p.until) : null;
  const active = !!(until && !Number.isNaN(until.getTime())
    && until.getTime() > new Date(now).getTime());
  return {
    active,
    plan: active ? (p.plan || 'premium') : 'free',
    until: until && !Number.isNaN(until.getTime()) ? until.toISOString() : null,
    source: p.source || null,
    daysLeft: active ? Math.ceil((until.getTime() - new Date(now).getTime()) / 86400000) : 0,
  };
}
const isPremium = (user, now) => premiumStatus(user, now).active;

/** New expiry when granting `days` (extends from current expiry if active). */
function premiumUntil(user, days, now = new Date()) {
  const st = premiumStatus(user, now);
  const base = st.active ? new Date(st.until).getTime() : new Date(now).getTime();
  return new Date(base + Math.max(1, Math.round(days) || 30) * 86400000).toISOString();
}

/* ---------------- promo codes ---------------- */
/* v11.4.2 ad-free benefit: separate from Premium. Redeeming an
   ad_free_days promo sets ad_free_until only — no premium plan,
   premium channels, limits or background play are granted. */
function adFreeStatus(user, now = new Date()) {
  const raw = user?.adFreeUntil || user?.ad_free_until || metaOf(user).adFree?.until || null;
  const until = raw ? new Date(raw) : null;
  const valid = until && !Number.isNaN(until.getTime());
  const active = !!(valid && until.getTime() > new Date(now).getTime());
  return { active, until: valid ? until.toISOString() : null,
    source: metaOf(user).adFree?.source || null, code: metaOf(user).adFree?.code || null,
    daysLeft: active ? Math.ceil((until.getTime() - new Date(now).getTime()) / 86400000) : 0 };
}
const isAdFree = (user, now) => adFreeStatus(user, now).active;
function adFreeUntil(user, days, now = new Date()) {
  const st = adFreeStatus(user, now);
  const base = st.active ? new Date(st.until).getTime() : new Date(now).getTime();
  return new Date(base + Math.max(1, Math.round(days) || 3) * 86400000).toISOString();
}
const promoBenefitLabel = (promo) => promo?.kind === 'ad_free_days'
  ? `${promo.value} ad-free day${promo.value === 1 ? '' : 's'} (no Premium)`
  : promo?.kind === 'percent_off' ? `${promo.value}% off` : `${promo?.value} premium days`;
const PROMO_KINDS = ['premium_days', 'percent_off', 'ad_free_days'];
function normalizePromo(input = {}) {
  const code = clean(input.code, 40).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (!code || code.length < 3) throw err(400, 'Promo code must be at least 3 characters (letters, numbers, - or _)');
  const kind = PROMO_KINDS.includes(input.kind) ? input.kind : 'premium_days';
  const value = kind === 'percent_off'
    ? Math.round(clampNum(input.value, 1, 100, 10))
    : Math.round(clampNum(input.value, 1, 366, 30));
  return {
    code, kind, value,
    campaign: clean(input.campaign, 80),
    maxUses: Math.round(clampNum(input.maxUses, 0, 100000, 0)), // 0 = unlimited
    expiresAt: input.expiresAt ? new Date(input.expiresAt).toISOString() : null,
    enabled: input.enabled !== false,
  };
}
/** Why a promo cannot be redeemed, or null when it can. */
function promoError(promo, redemptions = [], userId, now = new Date()) {
  if (!promo) return 'That promo code does not exist';
  if (promo.enabled === false) return 'That promo code is turned off';
  if (promo.expiresAt && new Date(promo.expiresAt).getTime() < new Date(now).getTime()) {
    return 'That promo code has expired';
  }
  const mine = redemptions.filter((r) => r.promoId === promo.id);
  if (promo.maxUses > 0 && mine.length >= promo.maxUses) return 'That promo code has reached its usage limit';
  if (userId && mine.some((r) => r.userId === userId)) return 'You have already used that promo code';
  return null;
}
const promoStats = (promo, redemptions = []) => {
  const mine = redemptions.filter((r) => r.promoId === promo.id);
  return {
    uses: mine.length,
    remaining: promo.maxUses > 0 ? Math.max(0, promo.maxUses - mine.length) : null,
    lastUsedAt: mine.length
      ? mine.map((r) => r.createdAt).sort().slice(-1)[0] : null,
  };
};

/* ---------------- attachments (proof / chat / files / offers) ---------------- */
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'];
const VIDEO_MIMES = ['video/mp4', 'video/webm', 'video/quicktime'];
const DOC_MIMES = ['application/pdf', 'text/plain', 'text/csv',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'];
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5MB per upload (data URL)

function attachmentKind(url) {
  const v = String(url || '').trim();
  if (!v) return null;
  const data = /^data:([\w.+-]+\/[\w.+-]+);base64,/i.exec(v);
  if (data) {
    const mime = data[1].toLowerCase();
    if (mime === 'image/gif') return 'gif';
    if (IMAGE_MIMES.includes(mime)) return 'image';
    if (VIDEO_MIMES.includes(mime)) return 'video';
    if (DOC_MIMES.includes(mime)) return 'document';
    return 'unsupported';
  }
  if (/^https?:\/\//i.test(v)) {
    const path = v.split(/[?#]/)[0].toLowerCase();
    if (path.endsWith('.gif')) return 'gif';
    if (/\.(png|jpe?g|webp|svg)$/.test(path)) return 'image';
    if (/\.(mp4|webm|mov|m4v)$/.test(path)) return 'video';
    if (/\.(pdf|txt|csv|docx?|xlsx?)$/.test(path)) return 'document';
    return 'link';
  }
  if (/^\/(?!\/)/.test(v)) return 'link'; // in-app path
  return 'unsupported';
}

/**
 * Validate one attachment {url, name}. kinds: allowed kinds list.
 * Returns a clean attachment record or throws with .status.
 */
function validateAttachment(input, { kinds = ['image', 'gif', 'video'], label = 'Attachment' } = {}) {
  const url = String(input?.url ?? input?.mediaUrl ?? input ?? '').trim();
  if (!url) throw err(400, `${label} link or upload is required`);
  const kind = attachmentKind(url);
  if (!kind || kind === 'unsupported' || !kinds.includes(kind)) {
    throw err(400, `${label} must be ${kinds.includes('document') ? 'an image, GIF, short video or document (PDF/TXT/CSV/Word/Excel)' : 'an image, GIF or short video'} — by link or upload from your device`);
  }
  // Attack 14 (selfie.jpg.php): name chain + content must both be safe.
  if (input?.name) {
    const nameProblem = v1146.uploadNameProblem(input.name);
    if (nameProblem) throw err(400, `${label}: ${nameProblem}`);
  }
  const data = /^data:([\w.+-]+\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(url);
  let bytes = null;
  if (data) {
    const mime = data[1].toLowerCase();
    const buf = Buffer.from(data[2].replace(/\s/g, ''), 'base64');
    const magicOk = mime === 'image/png' ? (buf[0] === 0x89 && buf[1] === 0x50)
      : mime === 'image/jpeg' ? (buf[0] === 0xff && buf[1] === 0xd8)
      : mime === 'image/gif' ? buf.toString('ascii', 0, 4) === 'GIF8'
      : mime === 'image/webp' ? buf.toString('ascii', 0, 4) === 'RIFF'
      : mime === 'image/svg+xml' ? !v1146.svgProblem(buf)
      : mime === 'video/mp4' || mime === 'video/quicktime' ? buf.toString('ascii', 4, 8) === 'ftyp'
      : mime === 'video/webm' ? (buf[0] === 0x1a && buf[1] === 0x45)
      : mime === 'application/pdf' ? buf.toString('ascii', 0, 4) === '%PDF'
      : true; // text/csv/office docs: extension+name checks above apply
    bytes = buf.length;
    // v10.2 quota-saver: uploads live in DB rows (storage + egress), so
    // saver mode caps images/GIFs at 1MB and video/docs at 2MB. The client
    // compresses images before upload; links are always unlimited-size.
    const saver = process.env.DB_SAVER !== '0';
    const cap = saver
      ? (kind === 'video' || kind === 'document' ? 2 * 1024 * 1024 : 1024 * 1024)
      : MAX_ATTACHMENT_BYTES;
    if (bytes > cap) {
      throw err(413, `${label} is too large (${(bytes / 1048576).toFixed(1)}MB) — max ${(cap / 1048576).toFixed(0)}MB upload in database-saver mode. Use a link for bigger files.`);
    }
    if (!magicOk) throw err(400, `${label} file content does not match its type — renamed files are rejected`);
  } else if (url.length > 2048) {
    throw err(400, `${label} link is too long (max 2048 characters)`);
  }
  return { url, kind, name: clean(input?.name, 160), bytes };
}
const validateAttachments = (list, opts) => (Array.isArray(list) ? list : [])
  .slice(0, 5).map((a) => validateAttachment(a, opts));

/* ---------------- homepage offers (ads / offers / announcements) ---------------- */
const OFFER_KINDS = ['offer', 'ad', 'announcement'];
const OFFER_AUDIENCES = ['all', 'free', 'premium'];
function offerVisibleTo(offer, { premium = false } = {}, now = new Date()) {
  if (!offer || offer.enabled === false) return false;
  const t = new Date(now).getTime();
  if (offer.startsAt && new Date(offer.startsAt).getTime() > t) return false;
  if (offer.endsAt && new Date(offer.endsAt).getTime() < t) return false;
  const aud = OFFER_AUDIENCES.includes(offer.audience) ? offer.audience : 'all';
  if (aud === 'premium' && !premium) return false;
  if (aud === 'free' && premium) return false;
  return true;
}

/* ---------------- attendance: stale open shift fix ---------------- */
/**
 * A record is stale when it is still open (no clock-out) and was
 * clocked in on an earlier London calendar day than `now`. The old
 * code only looked for today's open record, so a forgotten clock-out
 * left the employee stuck: yesterday's shift never closed.
 */
function isStaleOpen(record, now = new Date()) {
  if (!record || record.clockOutAt || !record.clockInAt) return false;
  return tz.dayKey(record.clockInAt) < tz.dayKey(now);
}
/**
 * When a stale shift auto-closes: the employee's shift end that day
 * ("HH:MM" London) if set and after clock-in, otherwise London
 * midnight at the end of the clock-in day. Never before clock-in+1min.
 */
function staleAutoCloseAt(record, shiftEnd) {
  const inAt = new Date(record.clockInAt);
  let close = tz.addDays(inAt, 1); // London midnight ending that day
  if (shiftEnd && /^\d{2}:\d{2}$/.test(shiftEnd)) {
    const [h, m] = shiftEnd.split(':').map(Number);
    const candidate = tz.wallTimeOnDay(inAt, h * 60 + m);
    if (candidate.getTime() > inAt.getTime()) close = candidate;
  }
  if (close.getTime() <= inAt.getTime()) close = new Date(inAt.getTime() + 60000);
  return close;
}
/** Patch that auto-closes a stale record (flagged for admin review). */
function autoClosePatch(record, shiftEnd, now = new Date()) {
  const closeAt = staleAutoCloseAt(record, shiftEnd);
  const breaks = (record.breaks || []).map((b) => (b.endAt
    ? b : { ...b, endAt: closeAt.toISOString() }));
  return {
    clockOutAt: closeAt.toISOString(),
    breaks,
    autoClosed: true,
    needsReview: true,
    autoClosedAt: new Date(now).toISOString(),
    note: [record.note, 'Auto-closed: clock-out was forgotten (needs review)']
      .filter(Boolean).join(' · '),
  };
}

/* ---------------- face recognition (descriptor matching) ---------------- */
const FACE_DESCRIPTOR_LENGTH = 128;
const FACE_MATCH_THRESHOLD = 0.5; // face-api.js: <0.6 same person; 0.5 is stricter
/** Deterministic descriptor seeded for the demo employee (demo mode only). */
const DEMO_FACE_DESCRIPTOR = Array.from({ length: FACE_DESCRIPTOR_LENGTH },
  (_, i) => Math.sin(i + 1) / 10);

function validateDescriptor(input) {
  const arr = Array.isArray(input) ? input : null;
  if (!arr || arr.length !== FACE_DESCRIPTOR_LENGTH) return null;
  const out = arr.map(Number);
  if (out.some((n) => !Number.isFinite(n) || Math.abs(n) > 2)) return null;
  return out;
}
/** Euclidean distance between two descriptors (null when invalid). */
function descriptorDistance(a, b) {
  const x = validateDescriptor(a); const y = validateDescriptor(b);
  if (!x || !y) return null;
  let sum = 0;
  for (let i = 0; i < FACE_DESCRIPTOR_LENGTH; i += 1) sum += (x[i] - y[i]) ** 2;
  return Math.sqrt(sum);
}
/** Average several enrolment samples into one descriptor. */
function averageDescriptors(samples) {
  const valid = (Array.isArray(samples) ? samples : [])
    .map(validateDescriptor).filter(Boolean);
  if (!valid.length) return null;
  return Array.from({ length: FACE_DESCRIPTOR_LENGTH },
    (_, i) => valid.reduce((s, d) => s + d[i], 0) / valid.length);
}
/** {match, distance} for a live descriptor vs the enrolled one. */
function faceMatch(enrolled, live, threshold = FACE_MATCH_THRESHOLD) {
  const distance = descriptorDistance(enrolled, live);
  if (distance === null) return { match: false, distance: null, reason: 'invalid_descriptor' };
  return { match: distance <= threshold, distance: Math.round(distance * 1000) / 1000 };
}

/* ---------------- employee profile ---------------- */
function normalizeEmployeeProfile(input = {}, base = {}) {
  const out = { ...base };
  const str = (key, max) => { if (input[key] !== undefined) out[key] = clean(input[key], max); };
  str('photoUrl', 6000000); str('department', 80); str('jobTitle', 80);
  str('employeeCode', 40); str('phone', 40); str('address', 300);
  if (input.managerId !== undefined) out.managerId = input.managerId || null;
  if (input.joiningDate !== undefined) {
    out.joiningDate = /^\d{4}-\d{2}-\d{2}$/.test(input.joiningDate || '')
      ? input.joiningDate : null;
  }
  if (input.emergencyContact !== undefined) {
    const e = input.emergencyContact || {};
    out.emergencyContact = {
      name: clean(e.name, 80), phone: clean(e.phone, 40),
      relation: clean(e.relation, 40),
    };
  }
  if (input.hourlyRate !== undefined) {
    out.hourlyRate = Math.round(clampNum(input.hourlyRate, 0, 10000, 0) * 100) / 100;
  }
  if (input.currency !== undefined) out.currency = clean(input.currency, 4).toUpperCase() || 'GBP';
  if (out.photoUrl) {
    // Photo by link or device upload (image only, <=2MB data URL).
    const att = validateAttachment({ url: out.photoUrl }, { kinds: ['image', 'gif'], label: 'Profile photo' });
    if (att.bytes && att.bytes > 2 * 1024 * 1024) throw err(413, 'Profile photo upload is too large — max 2MB');
    out.photoUrl = att.url;
  }
  return out;
}
/** Profile fields safe to show other staff (no rate / emergency contact). */
const publicEmployeeProfile = (profile = {}) => ({
  photoUrl: profile.photoUrl || '', department: profile.department || '',
  jobTitle: profile.jobTitle || '', employeeCode: profile.employeeCode || '',
  managerId: profile.managerId || null, joiningDate: profile.joiningDate || null,
});

/* ---------------- leave ---------------- */
const LEAVE_TYPES = ['annual', 'sick', 'personal', 'unpaid'];
const DEFAULT_LEAVE_BALANCES = { annual: 25, sick: 10, personal: 5, unpaid: 0 };
/** Inclusive day count between two YYYY-MM-DD dates (weekends counted). */
function leaveDays(startDate, endDate) {
  const a = new Date(`${startDate}T00:00:00Z`); const b = new Date(`${endDate}T00:00:00Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || b < a) return 0;
  return Math.round((b - a) / 86400000) + 1;
}
function leaveBalances(user, requests = []) {
  const stored = { ...DEFAULT_LEAVE_BALANCES, ...(metaOf(user).leaveBalances || {}) };
  const year = String(new Date().getFullYear());
  const used = Object.fromEntries(LEAVE_TYPES.map((t) => [t, 0]));
  const pending = { ...used };
  for (const r of requests.filter((x) => x.userId === user.id
    && String(x.startDate || '').startsWith(year))) {
    if (r.status === 'approved') used[r.type] = (used[r.type] || 0) + (r.days || 0);
    if (r.status === 'pending') pending[r.type] = (pending[r.type] || 0) + (r.days || 0);
  }
  return Object.fromEntries(LEAVE_TYPES.map((t) => [t, {
    allowance: stored[t] || 0, used: used[t] || 0, pending: pending[t] || 0,
    remaining: t === 'unpaid' ? null : (stored[t] || 0) - (used[t] || 0),
  }]));
}
const onLeaveOn = (requests, userId, dateStr) => requests.some((r) => r.userId === userId
  && r.status === 'approved' && r.startDate <= dateStr && r.endDate >= dateStr);

/* ---------------- shift rota ---------------- */
function normalizeShift(input = {}) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(input.date || '') ? input.date : null;
  const time = (v, fallback) => (/^\d{2}:\d{2}$/.test(v || '') ? v : fallback);
  if (!date) throw err(400, 'Shift date must be YYYY-MM-DD');
  return {
    userId: input.userId || null, date,
    start: time(input.start, '09:00'), end: time(input.end, '17:00'),
    role: clean(input.role, 60), notes: clean(input.notes, 300),
  };
}
/** Understaffed warnings for a week: days with fewer than minStaff shifts. */
function rotaWarnings(shifts = [], dates = [], minStaff = 2) {
  return dates.map((date) => {
    const count = shifts.filter((s) => s.date === date).length;
    return { date, scheduled: count, minStaff, understaffed: count < minStaff };
  }).filter((w) => w.understaffed);
}
const weekDates = (weekStart) => Array.from({ length: 7 }, (_, i) => {
  const d = new Date(`${weekStart}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + i);
  return d.toISOString().slice(0, 10);
});

/* ---------------- payroll ---------------- */
const OVERTIME_DAILY_HOURS = 8;
const OVERTIME_MULTIPLIER = 1.5;
/**
 * Monthly payslip from attendance records. Hours beyond 8 in a day are
 * overtime at 1.5x. workedSecondsFn is injected (v8.workedSeconds) so
 * breaks/auto-closed records are counted exactly like the timesheet.
 */
function payslip({ user, records = [], month, workedSecondsFn }) {
  const mine = records.filter((r) => r.userId === user.id
    && tz.dayKey(r.clockInAt).startsWith(month) && r.status !== 'absent');
  const byDay = new Map();
  for (const r of mine) {
    const day = tz.dayKey(r.clockInAt);
    byDay.set(day, (byDay.get(day) || 0) + workedSecondsFn(r) / 3600);
  }
  let regular = 0; let overtime = 0;
  for (const hours of byDay.values()) {
    regular += Math.min(hours, OVERTIME_DAILY_HOURS);
    overtime += Math.max(0, hours - OVERTIME_DAILY_HOURS);
  }
  const profile = metaOf(user).employeeProfile || {};
  const rate = Number(profile.hourlyRate) || 0;
  const round2 = (n) => Math.round(n * 100) / 100;
  return {
    userId: user.id, name: user.name || user.email, email: user.email,
    month, daysWorked: byDay.size,
    regularHours: round2(regular), overtimeHours: round2(overtime),
    totalHours: round2(regular + overtime),
    hourlyRate: rate, currency: profile.currency || 'GBP',
    regularPay: round2(regular * rate),
    overtimePay: round2(overtime * rate * OVERTIME_MULTIPLIER),
    grossPay: round2(regular * rate + overtime * rate * OVERTIME_MULTIPLIER),
    needsReview: mine.filter((r) => r.needsReview).length,
  };
}

/* ---------------- onboarding ---------------- */
const DEFAULT_ONBOARDING_STEPS = [
  { title: 'Sign contract', kind: 'document' },
  { title: 'Upload ID proof', kind: 'document' },
  { title: 'Watch training videos', kind: 'training', linkUrl: '' },
  { title: 'Register face for clock in/out', kind: 'face' },
  { title: 'Read staff SOPs (knowledge base)', kind: 'training' },
  { title: 'Manager sign-off', kind: 'signoff' },
];
function normalizeOnboardingSteps(steps) {
  const list = Array.isArray(steps) && steps.length ? steps : DEFAULT_ONBOARDING_STEPS;
  return list.slice(0, 30).map((s, i) => ({
    id: clean(s.id, 40) || `step-${i + 1}`,
    title: clean(s.title, 160) || `Step ${i + 1}`,
    kind: ['document', 'training', 'face', 'signoff', 'task'].includes(s.kind) ? s.kind : 'task',
    linkUrl: clean(s.linkUrl, 2048),
  }));
}
const onboardingProgress = (record) => {
  const steps = record?.steps || [];
  const done = steps.filter((s) => s.done).length;
  return {
    done, total: steps.length,
    percent: steps.length ? Math.round((done / steps.length) * 100) : 0,
    complete: steps.length > 0 && done === steps.length,
  };
};

/* ---------------- knowledge base ---------------- */
function kbSearch(articles = [], query = '', category = '') {
  const q = clean(query, 120).toLowerCase();
  return articles.filter((a) => {
    if (category && a.category !== category) return false;
    if (!q) return true;
    return `${a.title} ${a.body} ${a.category} ${(a.tags || []).join(' ')} ${a.summary || ''}`
      .toLowerCase().includes(q);
  }).sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)
    || String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
}
function normalizeKbArticle(body = {}, base = {}) {
  const title = clean(body.title ?? base.title, 200);
  if (!title) return null;
  const tags = (Array.isArray(body.tags) ? body.tags : String(body.tags ?? (base.tags || []).join(',')).split(','))
    .map((t) => clean(t, 40).toLowerCase()).filter(Boolean).slice(0, 12);
  return {
    title,
    body: clean(body.body ?? base.body, 20000),
    summary: clean(body.summary ?? base.summary, 300),
    category: clean(body.category ?? base.category, 80) || 'General',
    tags: [...new Set(tags)],
    pinned: body.pinned !== undefined ? !!body.pinned : !!base.pinned,
    visibility: 'staff',
  };
}

/* ---------------- meetings ---------------- */
/** Action items: [{title, assigneeId, deadline}] -> clean list. */
function normalizeActionItems(items = []) {
  return (Array.isArray(items) ? items : []).slice(0, 20)
    .map((a) => ({
      title: clean(a.title, 200), assigneeId: a.assigneeId || null,
      deadline: a.deadline || null, taskId: a.taskId || null,
    })).filter((a) => a.title);
}

/* ---------------- staff files ---------------- */
/** Can this staff member see a folder? allowedPermissions empty = all staff. */
function folderVisible(folder, permissions = [], isSuper = false) {
  if (isSuper) return true;
  const allowed = folder?.allowedPermissions || [];
  if (!allowed.length) return true;
  return allowed.some((k) => permissions.includes(k));
}

module.exports = {
  clean, clampNum, err, metaOf,
  premiumStatus, isPremium, premiumUntil, adFreeStatus, isAdFree, adFreeUntil, promoBenefitLabel,
  PROMO_KINDS, normalizePromo, promoError, promoStats,
  IMAGE_MIMES, VIDEO_MIMES, DOC_MIMES, MAX_ATTACHMENT_BYTES,
  attachmentKind, validateAttachment, validateAttachments,
  OFFER_KINDS, OFFER_AUDIENCES, offerVisibleTo,
  isStaleOpen, staleAutoCloseAt, autoClosePatch,
  FACE_DESCRIPTOR_LENGTH, FACE_MATCH_THRESHOLD, DEMO_FACE_DESCRIPTOR,
  validateDescriptor, descriptorDistance, averageDescriptors, faceMatch,
  normalizeKbArticle,
  normalizeEmployeeProfile, publicEmployeeProfile,
  LEAVE_TYPES, DEFAULT_LEAVE_BALANCES, leaveDays, leaveBalances, onLeaveOn,
  normalizeShift, rotaWarnings, weekDates,
  OVERTIME_DAILY_HOURS, OVERTIME_MULTIPLIER, payslip,
  DEFAULT_ONBOARDING_STEPS, normalizeOnboardingSteps, onboardingProgress,
  kbSearch, normalizeActionItems, folderVisible,
};
