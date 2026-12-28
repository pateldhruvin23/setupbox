'use strict';
/** v8 advanced admin — pure logic (unit-tested, no DB / HTTP). */

const FEATURE_FLAGS = [
  { key: 'registrations', label: 'New registrations', hint: 'Allow new accounts to sign up' },
  { key: 'store', label: 'Channel store', hint: 'Public store browsing and adding channels' },
  { key: 'autoSync', label: 'YouTube auto-sync', hint: 'Background checks for new uploads' },
  { key: 'voice', label: 'Voice assistant', hint: 'Voice commands in app and remote' },
  { key: 'catchup', label: 'Catch-up TV', hint: 'Watch programmes from the last 7 days' },
  { key: 'push', label: 'Push notifications', hint: 'Web push delivery' },
  { key: 'guestMode', label: 'Guest remote mode', hint: 'Guest codes / PIN remote access' },
  { key: 'share', label: 'Channel sharing', hint: 'Share links, preview cards and join codes' },
  { key: 'whatsappOtp', label: 'WhatsApp OTP login', hint: 'Phone-number login/register via WhatsApp code (needs WA_OTP gateway or Meta env on server)' },
  { key: 'maintenance', label: 'Maintenance mode', hint: 'Normal users see a maintenance page; staff bypass' },
];
const FLAG_KEYS = FEATURE_FLAGS.map((f) => f.key);
const defaultFlags = () => Object.fromEntries(FLAG_KEYS.map((k) => [k, k !== 'maintenance']));
function normalizeFlags(input, base = defaultFlags()) {
  const out = { ...base };
  if (input && typeof input === 'object') {
    for (const k of FLAG_KEYS) if (input[k] !== undefined) out[k] = !!input[k];
  }
  return out;
}

/** Major actions that can be approval-gated per role / employee. */
const APPROVAL_ACTIONS = [
  { key: 'user.delete', label: 'Delete a user' },
  { key: 'channel.delete', label: 'Delete a channel' },
  { key: 'user.ban', label: 'Ban a user' },
  { key: 'bulk.delete', label: 'Bulk delete' },
  { key: 'flags.change', label: 'Change feature flags / maintenance' },
  { key: 'settings.change', label: 'Change global user-side settings' },
  { key: 'announcement.all', label: 'Announcement to everyone' },
  { key: 'data.export', label: 'Export data (CSV)' },
  { key: 'premium.grant', label: 'Grant premium to a user' },
  { key: 'promo.create', label: 'Create a promo code' },
  { key: 'payroll.export', label: 'Export payroll (CSV)' },
  { key: 'attendance.delete', label: 'Delete an attendance record' },
  { key: 'rota.ai.publish', label: 'Publish AI-generated rota' },
];
const APPROVAL_KEYS = APPROVAL_ACTIONS.map((a) => a.key);
const DEFAULT_APPROVAL_REQUIRED = ['user.delete', 'channel.delete', 'bulk.delete', 'flags.change', 'settings.change', 'announcement.all', 'data.export', 'premium.grant', 'payroll.export', 'attendance.delete', 'rota.ai.publish'];
const normalizeApprovalRequired = (input) => (Array.isArray(input)
  ? [...new Set(input.filter((k) => APPROVAL_KEYS.includes(k)))]
  : [...DEFAULT_APPROVAL_REQUIRED]);

/* ---------- IP / CIDR matching (IPv4 + exact IPv6) ---------- */
const ipv4ToInt = (ip) => {
  const parts = String(ip || '').trim().split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p); if (v > 255) return null;
    n = (n * 256) + v;
  }
  return n >>> 0;
};
function ipMatchesRule(ip, rule) {
  const cleanIp = String(ip || '').replace(/^::ffff:/i, '').trim();
  const cleanRule = String(rule || '').trim();
  if (!cleanIp || !cleanRule) return false;
  if (!cleanRule.includes('/')) return cleanIp.toLowerCase() === cleanRule.toLowerCase();
  const [base, bitsRaw] = cleanRule.split('/');
  const bits = Number(bitsRaw);
  const ipInt = ipv4ToInt(cleanIp); const baseInt = ipv4ToInt(base);
  if (ipInt === null || baseInt === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}
const ipAllowed = (ip, rules) => !Array.isArray(rules) || rules.length === 0
  || rules.some((r) => ipMatchesRule(ip, r));
const validIpRule = (rule) => {
  const r = String(rule || '').trim();
  if (!r) return false;
  if (r.includes('/')) {
    const [base, bits] = r.split('/');
    return ipv4ToInt(base) !== null && Number.isInteger(Number(bits)) && Number(bits) >= 0 && Number(bits) <= 32;
  }
  return ipv4ToInt(r) !== null || /^[0-9a-f:]+$/i.test(r);
};

/* ---------- attendance ---------- */
const dayKey = (d) => {
  const x = new Date(d); if (Number.isNaN(x.getTime())) return '';
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
/** Worked seconds for one attendance record (breaks subtracted). */
function workedSeconds(record, now = new Date()) {
  if (!record?.clockInAt) return 0;
  const start = new Date(record.clockInAt).getTime();
  const end = record.clockOutAt ? new Date(record.clockOutAt).getTime() : new Date(now).getTime();
  if (!(end > start)) return 0;
  let breaks = 0;
  for (const b of record.breaks || []) {
    const bs = new Date(b.startAt).getTime();
    const be = b.endAt ? new Date(b.endAt).getTime() : Math.min(end, new Date(now).getTime());
    if (be > bs) breaks += Math.min(be, end) - Math.max(bs, start);
  }
  return Math.max(0, Math.round((end - start - Math.max(0, breaks)) / 1000));
}
const onBreak = (record) => !!(record && !record.clockOutAt
  && (record.breaks || []).some((b) => !b.endAt));
/** late / absent flags vs optional "HH:MM" shift start. */
function attendanceFlags(record, shiftStart, dateStr, now = new Date()) {
  const flags = [];
  if (!shiftStart || !/^\d{2}:\d{2}$/.test(shiftStart)) return flags;
  const [h, m] = shiftStart.split(':').map(Number);
  const shiftAt = new Date(`${dateStr}T00:00:00`); shiftAt.setHours(h, m, 0, 0);
  if (record?.clockInAt) {
    if (new Date(record.clockInAt).getTime() > shiftAt.getTime() + 10 * 60000) flags.push('late');
  } else if (new Date(now).getTime() > shiftAt.getTime() + 60 * 60000
    && dayKey(now) === dateStr) flags.push('absent');
  return flags;
}

/* ---------- tasks / performance ---------- */
const taskOverdue = (task, now = new Date()) => !!(task && task.status !== 'done'
  && task.deadline && new Date(task.deadline).getTime() < new Date(now).getTime());
function performanceFor({ userId, tasks = [], audit = [], attendance = [], approvals = [], since, until }) {
  const inRange = (d) => {
    const t = new Date(d).getTime();
    return t >= new Date(since).getTime() && t <= new Date(until).getTime();
  };
  const mine = tasks.filter((t) => t.assigneeId === userId);
  const done = mine.filter((t) => t.status === 'done' && t.completedAt && inRange(t.completedAt));
  const doneOnTime = done.filter((t) => !t.deadline
    || new Date(t.completedAt).getTime() <= new Date(t.deadline).getTime());
  const actions = audit.filter((a) => a.adminId === userId && inRange(a.createdAt));
  const hours = attendance.filter((r) => r.userId === userId && inRange(r.clockInAt))
    .reduce((sum, r) => sum + workedSeconds(r, until), 0) / 3600;
  const handled = approvals.filter((a) => a.decidedBy === userId && a.decidedAt && inRange(a.decidedAt));
  return {
    userId,
    tasksAssigned: mine.filter((t) => inRange(t.createdAt)).length,
    tasksDone: done.length,
    tasksOnTime: doneOnTime.length,
    onTimeRate: done.length ? Math.round((doneOnTime.length / done.length) * 100) : null,
    tasksOverdue: mine.filter((t) => taskOverdue(t, until)).length,
    actions: actions.length,
    attendanceHours: Math.round(hours * 10) / 10,
    approvalsHandled: handled.length,
  };
}

/* ---------- scheduled announcements / banners ---------- */
const announcementDue = (a, now = new Date()) => !!(a && a.status === 'scheduled'
  && a.scheduledAt && new Date(a.scheduledAt).getTime() <= new Date(now).getTime());
function nextRecurrence(a, from = new Date()) {
  if (!a?.recurrence || a.recurrence === 'none') return null;
  const step = a.recurrence === 'daily' ? 86400000 : a.recurrence === 'weekly' ? 7 * 86400000 : null;
  if (!step) return null;
  let t = new Date(a.scheduledAt || from).getTime();
  while (t <= new Date(from).getTime()) t += step;
  return new Date(t).toISOString();
}
function bannerActive(b, now = new Date(), audience = 'all') {
  if (!b || b.enabled === false) return false;
  const t = new Date(now).getTime();
  if (b.startsAt && new Date(b.startsAt).getTime() > t) return false;
  if (b.endsAt && new Date(b.endsAt).getTime() < t) return false;
  if (b.audience && b.audience !== 'all' && audience !== 'all' && b.audience !== audience) return false;
  return true;
}

/* ---------- dashboard widgets ---------- */
const WIDGETS = [
  { key: 'live', label: 'Live now' },
  { key: 'totals', label: 'Totals' },
  { key: 'signups', label: 'Signups today' },
  { key: 'watching', label: 'Watching by channel' },
  { key: 'activity', label: 'Recent activity' },
  { key: 'tasks', label: 'My tasks' },
  { key: 'approvals', label: 'Pending approvals' },
  { key: 'alerts', label: 'Alerts' },
];
const WIDGET_KEYS = WIDGETS.map((w) => w.key);
function normalizeLayout(input) {
  const seen = new Set(); const out = [];
  for (const item of Array.isArray(input) ? input : []) {
    const key = typeof item === 'string' ? item : item?.key;
    if (!WIDGET_KEYS.includes(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, hidden: !!(typeof item === 'object' && item.hidden) });
  }
  for (const key of WIDGET_KEYS) if (!seen.has(key)) out.push({ key, hidden: false });
  return out;
}

/* ---------- advanced analytics ---------- */
function advancedAnalytics({ users = [], events = [], searches = [], channels = [], days = 30, now = new Date() }) {
  const nowMs = new Date(now).getTime();
  const since = nowMs - days * 86400000;
  const inDays = (d, n) => new Date(d).getTime() >= nowMs - n * 86400000;
  // Retention: of users who joined >N days ago, % active (event) in last N days.
  const retention = [1, 7, 30].map((n) => {
    const cohort = users.filter((u) => new Date(u.createdAt).getTime() <= nowMs - n * 86400000);
    const activeIds = new Set(events.filter((e) => e.userId && inDays(e.createdAt, n)).map((e) => e.userId));
    const retained = cohort.filter((u) => activeIds.has(u.id)).length;
    return { days: n, cohort: cohort.length, retained, rate: cohort.length ? Math.round((retained / cohort.length) * 100) : null };
  });
  const growth = [];
  for (let i = Math.min(days, 30) - 1; i >= 0; i -= 1) {
    const day = dayKey(new Date(nowMs - i * 86400000));
    growth.push({
      day,
      signups: users.filter((u) => dayKey(u.createdAt) === day).length,
      plays: events.filter((e) => e.type === 'play' && dayKey(e.createdAt) === day).length,
    });
  }
  const searchCounts = new Map();
  for (const s of searches) {
    if (new Date(s.createdAt).getTime() < since) continue;
    const q = String(s.query || '').trim().toLowerCase(); if (!q) continue;
    searchCounts.set(q, (searchCounts.get(q) || 0) + 1);
  }
  const topSearches = [...searchCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([query, count]) => ({ query, count }));
  const split = (values) => {
    const m = new Map();
    for (const v of values) m.set(v || 'Unknown', (m.get(v || 'Unknown') || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, count }));
  };
  const deviceSplit = split(users.map((u) => u.staffMeta?.lastDevice));
  const countrySplit = split(users.map((u) => u.staffMeta?.lastCountry));
  const watchedIds = new Set(events.filter((e) => e.type === 'play' && e.userId).map((e) => e.userId));
  const creatorIds = new Set(channels.map((c) => c.ownerId));
  const funnel = [
    { step: 'Signed up', count: users.length },
    { step: 'Email verified', count: users.filter((u) => u.emailVerified).length },
    { step: 'Created a channel', count: users.filter((u) => creatorIds.has(u.id)).length },
    { step: 'Watched something', count: users.filter((u) => watchedIds.has(u.id)).length },
  ].map((r, i, arr) => ({
    ...r,
    conversion: i === 0 || !arr[0].count ? 100 : Math.round((r.count / arr[0].count) * 100),
  }));
  return { days, retention, growth, topSearches, deviceSplit, countrySplit, funnel };
}

/* ---------- alerts ---------- */
function evaluateAlerts({
  signupsLastHour = 0, signupsBaselineHourly = 0, pendingApprovals = [],
  overdueTasks = [], emailOk = true, pushOk = true, now = new Date(),
} = {}) {
  const alerts = [];
  if (signupsLastHour >= 10 && signupsLastHour > Math.max(5, signupsBaselineHourly * 3)) {
    alerts.push({ type: 'signup_spike', severity: 'warning', title: 'Signup spike', body: `${signupsLastHour} signups in the last hour.` });
  }
  const old = pendingApprovals.filter((a) => a.status === 'pending'
    && new Date(now).getTime() - new Date(a.createdAt).getTime() > 24 * 3600000);
  if (old.length) alerts.push({ type: 'approval_old', severity: 'warning', title: 'Approvals waiting over 24h', body: `${old.length} approval request(s) are still pending.` });
  const overdue = overdueTasks.filter((t) => taskOverdue(t, now));
  if (overdue.length) alerts.push({ type: 'task_overdue', severity: 'info', title: 'Overdue employee tasks', body: `${overdue.length} task(s) are past deadline.` });
  if (!emailOk) alerts.push({ type: 'email_down', severity: 'critical', title: 'Email not configured / failing', body: 'Verification and invite emails cannot be sent.' });
  if (!pushOk) alerts.push({ type: 'push_down', severity: 'info', title: 'Push notifications not configured', body: 'Add VAPID keys on Render to enable push.' });
  return alerts;
}

const deviceLabel = (ua = '') => {
  const s = String(ua);
  if (/iphone|ipad/i.test(s)) return 'iPhone/iPad';
  if (/android/i.test(s)) return 'Android';
  if (/windows/i.test(s)) return 'Windows';
  if (/macintosh|mac os/i.test(s)) return 'Mac';
  if (/linux/i.test(s)) return 'Linux';
  return s ? 'Other' : 'Unknown';
};

module.exports = {
  FEATURE_FLAGS, FLAG_KEYS, defaultFlags, normalizeFlags,
  APPROVAL_ACTIONS, APPROVAL_KEYS, DEFAULT_APPROVAL_REQUIRED, normalizeApprovalRequired,
  ipMatchesRule, ipAllowed, validIpRule,
  dayKey, workedSeconds, onBreak, attendanceFlags,
  taskOverdue, performanceFor,
  announcementDue, nextRecurrence, bannerActive,
  WIDGETS, WIDGET_KEYS, normalizeLayout,
  advancedAnalytics, evaluateAlerts, deviceLabel,
};
