'use strict';
/**
 * v10.11 AI Employees — pure logic (routing, guardrails, shifts,
 * performance, real-data reports, optional AI-brain text polish).
 * No DB/HTTP here except callAiText with injected fetch for tests.
 * Reports are built only from the snapshot passed in; empty data is
 * reported plainly, never invented.
 */
const adsx = require('./ads1010');
const v9 = require('./v9');

const clean = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const AUTONOMY = ['suggest', 'approval', 'auto-safe'];
const TASK_STATUSES = ['queued', 'working', 'waiting', 'done', 'failed'];
const SCOPES = [
  'reports', 'drafts', 'flags', 'content', 'youtube', 'creative', 'social',
  'ads', 'support', 'revenue', 'system', 'approvals',
];

const EMPLOYEES = [
  {
    key: 'operations', name: 'Aarav', role: 'Operations Manager', colour: '#4f46e5',
    emoji: '🧭', autonomy: 'approval',
    blurb: 'Daily briefing, routes work to the right AI employee, summarises approvals.',
    permissions: ['reports', 'drafts', 'flags', 'approvals', 'system'],
    keywords: ['briefing', 'summary', 'summarise', 'summarize', 'route', 'assign', 'team', 'operations', 'overall', 'sab kuch', 'report do', 'aaj ka', 'today', 'status batao', 'kya chal raha'],
  },
  {
    key: 'content', name: 'Meera', role: 'Content Manager', colour: '#0891b2',
    emoji: '📺', autonomy: 'approval',
    blurb: 'Channel health, gaps, duplicates, broken shows and title-fix proposals.',
    permissions: ['reports', 'drafts', 'flags', 'content'],
    keywords: ['content', 'channel health', 'duplicate', 'broken', 'title', 'gap', 'shows check', 'channel check', 'saaf', 'cleanup', 'dead link', 'missing'],
  },
  {
    key: 'youtube', name: 'Kabir', role: 'YouTube Discovery', colour: '#dc2626',
    emoji: '▶️', autonomy: 'suggest',
    blurb: 'Legal YouTube discovery proposals only — nothing is added without approval.',
    permissions: ['reports', 'drafts', 'youtube', 'content'],
    keywords: ['youtube', 'discover', 'discovery', 'new shows', 'find videos', 'search videos', 'naye shows', 'videos dhund', 'trending'],
  },
  {
    key: 'creative', name: 'Zoya', role: 'Creative & Thumbnail', colour: '#db2777',
    emoji: '🎨', autonomy: 'approval',
    blurb: 'Banner, offer and trailer drafts. Publishing always needs approval.',
    permissions: ['reports', 'drafts', 'creative'],
    keywords: ['banner', 'thumbnail', 'creative', 'poster', 'trailer', 'offer design', 'design', 'logo', 'image banao', 'banner banao'],
  },
  {
    key: 'social', name: 'Ishaan', role: 'Instagram & Social', colour: '#9333ea',
    emoji: '📱', autonomy: 'suggest',
    blurb: 'Captions, reel scripts and a 7-day calendar — drafts only, never auto-posts.',
    permissions: ['reports', 'drafts', 'social'],
    keywords: ['instagram', 'social', 'caption', 'reel', 'calendar', 'post draft', 'hashtag', 'insta'],
  },
  {
    key: 'ads', name: 'Rohan', role: 'Ads Manager', colour: '#d97706',
    emoji: '📣', autonomy: 'approval',
    blurb: 'Ad pacing, CTR/CPM/skip, fraud flags and moderation drafts.',
    permissions: ['reports', 'drafts', 'flags', 'ads'],
    keywords: ['ads', 'advert', 'campaign', 'ctr', 'cpm', 'pacing', 'fraud', 'skip rate', 'ad check', 'moderation'],
  },
  {
    key: 'support', name: 'Ananya', role: 'Support & Moderation', colour: '#059669',
    emoji: '🛟', autonomy: 'approval',
    blurb: 'Support triage, reply drafts and moderation flags.',
    permissions: ['reports', 'drafts', 'flags', 'support'],
    keywords: ['support', 'complaint', 'problem', 'user issue', 'reply', 'moderation', 'spam', 'shikayat', 'help request', 'ticket'],
  },
  {
    key: 'revenue', name: 'Vikram', role: 'Revenue & System Watch', colour: '#0f766e',
    emoji: '💷', autonomy: 'approval',
    blurb: 'Premium, churn risk, promo usage, system health, DB and version alerts.',
    permissions: ['reports', 'drafts', 'flags', 'revenue', 'system'],
    keywords: ['revenue', 'premium', 'churn', 'promo', 'money', 'paisa', 'system', 'health', 'database', 'db', 'version', 'alert', 'expiry', 'expire'],
  },
];
const employeeDef = (key) => EMPLOYEES.find((e) => e.key === key) || null;

function defaultProfile(def) {
  return {
    key: def.key, name: def.name, role: def.role, colour: def.colour,
    emoji: def.emoji, blurb: def.blurb, onDuty: true,
    shift: { mode: 'always', start: '09:00', end: '18:00', days: [1, 2, 3, 4, 5, 6, 0] },
    autonomy: def.autonomy, permissions: [...def.permissions],
  };
}
const COLOURS = /^#[0-9a-f]{6}$/i;
function normalizeProfile(input = {}, base = null) {
  const def = employeeDef(input.key || base?.key) || EMPLOYEES[0];
  const b = base || defaultProfile(def);
  const shiftIn = (input.shift && typeof input.shift === 'object') ? input.shift : {};
  const time = (v, fb) => {
    const m = /^(\d{2}):(\d{2})$/.exec(String(v || ''));
    return m && Number(m[1]) <= 23 && Number(m[2]) <= 59 ? String(v) : fb;
  };
  const days = Array.isArray(shiftIn.days)
    ? [...new Set(shiftIn.days.map(Number).filter((d) => d >= 0 && d <= 6))]
    : b.shift.days;
  return {
    key: def.key,
    name: clean(input.name ?? b.name, 60) || def.name,
    role: clean(input.role ?? b.role, 80) || def.role,
    colour: COLOURS.test(String(input.colour || '')) ? input.colour : b.colour,
    emoji: clean(input.emoji ?? b.emoji, 8) || def.emoji,
    blurb: clean(input.blurb ?? b.blurb, 240) || def.blurb,
    onDuty: input.onDuty === undefined ? !!b.onDuty : !!input.onDuty,
    shift: {
      mode: ['always', 'hours'].includes(shiftIn.mode) ? shiftIn.mode : b.shift.mode,
      start: time(shiftIn.start, b.shift.start),
      end: time(shiftIn.end, b.shift.end),
      days: days.length ? days : b.shift.days,
    },
    autonomy: AUTONOMY.includes(input.autonomy) ? input.autonomy : b.autonomy,
    permissions: Array.isArray(input.permissions)
      ? [...new Set(input.permissions.filter((p) => SCOPES.includes(p)))]
      : [...b.permissions],
  };
}

/** London wall-clock parts for shift/daily checks. */
function londonParts(now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London', weekday: 'short', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(now);
    const get = (t) => parts.find((p) => p.type === t)?.value;
    const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
    return {
      dateKey: `${get('year')}-${get('month')}-${get('day')}`,
      weekday, hour: Number(get('hour')) % 24, minute: Number(get('minute')),
    };
  } catch {
    return {
      dateKey: now.toISOString().slice(0, 10), weekday: now.getUTCDay(),
      hour: now.getUTCHours(), minute: now.getUTCMinutes(),
    };
  }
}
function isOnDuty(profile, now = new Date()) {
  if (!profile || profile.onDuty === false) return false;
  const shift = profile.shift || {};
  if (shift.mode !== 'hours') return true;
  const p = londonParts(now);
  if (Array.isArray(shift.days) && shift.days.length && !shift.days.includes(p.weekday)) return false;
  const mins = p.hour * 60 + p.minute;
  const toMins = (t) => { const [h, m] = String(t || '00:00').split(':').map(Number); return h * 60 + m; };
  const start = toMins(shift.start); const end = toMins(shift.end);
  return start <= end ? (mins >= start && mins < end) : (mins >= start || mins < end);
}

/** Route a task (EN/Hinglish) to an employee key. Manager = operations. */
function routeTask(text, profiles = EMPLOYEES.map(defaultProfile), now = new Date()) {
  const t = ` ${String(text || '').toLowerCase()} `;
  let best = null;
  for (const def of EMPLOYEES) {
    if (def.key === 'operations') continue;
    let score = 0;
    for (const kw of def.keywords) if (t.includes(kw)) score += kw.includes(' ') ? 3 : 2;
    // Naming the employee routes to them ("Meera, channel check karo").
    const profile = profiles.find((p) => p.key === def.key);
    if (profile && t.includes(` ${profile.name.toLowerCase()} `)) score += 5;
    if (score && (!best || score > best.score)) best = { key: def.key, score };
  }
  if (!best) return { key: 'operations', score: 0, reason: 'No specialist matched — Operations Manager will handle / route it.' };
  const profile = profiles.find((p) => p.key === best.key);
  if (profile && !isOnDuty(profile, now)) {
    return { ...best, offDuty: true, reason: `${profile.name} (${profile.role}) matches but is off duty — task stays queued for their shift.` };
  }
  return { ...best, reason: `Matched ${employeeDef(best.key).role} keywords.` };
}

/**
 * Guardrails: major actions ALWAYS need the Approval Inbox, whatever
 * the autonomy. Safe work = report / draft / flag only.
 */
const MAJOR_RULES = [
  ['publish', /\b(publish|go live|live kar|live karo|publish karo)\b/i, 'Publish'],
  ['post', /\b(post|post karo|instagram par daal|daal do|upload karo)\b/i, 'Post to social'],
  ['send', /\b(send|bhej|bhejo|email karo|announce|announcement bhejo|notify karo)\b/i, 'Send message/announcement'],
  ['delete', /\b(delete|remove|hata|hatao|mita|delete karo)\b/i, 'Delete'],
  ['ban', /\b(ban|block user|ban karo|suspend user)\b/i, 'Ban/suspend user'],
  ['refund', /\b(refund|paisa wapas|credit note)\b/i, 'Refund/credit'],
  ['price', /\b(price|rate|charge|premium price|ad rate|price badha|price change|rate change)\b/i, 'Change price/rate'],
  ['approve_ad', /\b(approve ad|ad approve|ad live|activate ad)\b/i, 'Approve/activate ad'],
];
function classifyTask(text) {
  const t = String(text || '');
  // Draft/report wording is safe even when it mentions a major noun
  // ("draft a post", "refund report banao").
  const draftOnly = /\b(draft|report|summary|check|batao|dikhao|suggest|proposal|plan banao|draft banao)\b/i.test(t)
    && !/\b(karo|kar do|bhej|publish|delete|ban|refund karo)\b/i.test(t);
  if (draftOnly) return { major: false, action: null, label: null, safeKind: 'draft' };
  for (const [action, re, label] of MAJOR_RULES) {
    if (re.test(t)) return { major: true, action, label, safeKind: null };
  }
  return { major: false, action: null, label: null, safeKind: 'report' };
}
/** What an autonomy level may do without a human. Major = never. */
function autonomyAllows(autonomy, kind) {
  if (kind === 'major') return false;
  if (autonomy === 'suggest') return kind === 'report';
  if (autonomy === 'approval') return kind === 'report' || kind === 'draft';
  if (autonomy === 'auto-safe') return ['report', 'draft', 'flag'].includes(kind);
  return false;
}

function performanceFor(tasks = [], activity = []) {
  const done = tasks.filter((t) => t.status === 'done').length;
  const failed = tasks.filter((t) => t.status === 'failed').length;
  const waiting = tasks.filter((t) => t.status === 'waiting').length;
  const queued = tasks.filter((t) => t.status === 'queued').length;
  const finished = done + failed;
  return {
    tasks: tasks.length, done, failed, waiting, queued,
    successRate: finished ? Math.round((100 * done) / finished) : null,
    approvalsRaised: activity.filter((a) => a.kind === 'approval_raised').length,
    flags: activity.filter((a) => a.kind === 'flag').length,
    drafts: activity.filter((a) => a.kind === 'draft').length,
    lastActiveAt: activity[0]?.at || tasks[0]?.updatedAt || tasks[0]?.createdAt || null,
  };
}

/** Daily briefing due? Once per London date, at/after briefing hour. */
function dailyDue({ lastDateKey, now = new Date(), hour = 9, enabled = true }) {
  if (!enabled) return false;
  const p = londonParts(now);
  return p.hour >= hour && lastDateKey !== p.dateKey;
}

/* ---------------- real-data reports ---------------- */
const money = (n) => `£${(Number(n) || 0).toFixed(2)}`;
const list = (rows, fmt, max = 8) => rows.slice(0, max).map(fmt);
function emptyReport(title, what) {
  return {
    title, empty: true,
    summary: `No ${what} yet — nothing to report. This is real empty data, not a guess.`,
    lines: [], proposals: [], metrics: {},
  };
}

function contentFindings(snap) {
  const channels = snap.channels || []; const shows = snap.shows || [];
  const byChannel = new Map();
  for (const s of shows) {
    if (!byChannel.has(s.channelId)) byChannel.set(s.channelId, []);
    byChannel.get(s.channelId).push(s);
  }
  const issues = [];
  for (const c of channels) {
    const mine = byChannel.get(c.id) || [];
    const problems = [];
    if (!c.logoUrl) problems.push('no logo');
    if (!clean(c.description)) problems.push('no description');
    if (!clean(c.category)) problems.push('no category');
    if (mine.length === 0) problems.push('no shows');
    else if (mine.length < 5) problems.push(`only ${mine.length} show(s)`);
    if (problems.length) issues.push({ channel: c, problems, showCount: mine.length });
  }
  const seen = new Map(); const duplicates = [];
  for (const s of shows) {
    const key = (s.youtubeVideoId || clean(s.title).toLowerCase());
    if (!key) continue;
    if (seen.has(key)) duplicates.push({ show: s, of: seen.get(key) });
    else seen.set(key, s);
  }
  const broken = [];
  for (const r of snap.linkChecks || []) {
    for (const issue of r.issues || []) {
      if (['broken', 'deleted', 'private', 'dead'].includes(issue.kind || issue.type)) {
        broken.push({ channelId: r.channelId, ...issue });
      }
    }
  }
  const titleProposals = shows
    .filter((s) => {
      const t = String(s.title || '');
      const letters = (t.match(/[A-Za-z]/g) || []).length;
      const caps = (t.match(/[A-Z]/g) || []).length;
      return (letters > 12 && caps / letters > 0.75) || /!!!+/.test(t) || t.length > 90;
    })
    .slice(0, 10)
    .map((s) => ({
      showId: s.id, from: s.title,
      to: clean(s.title.replace(/!{2,}/g, '!').toLowerCase().replace(/\b\w/g, (m) => m.toUpperCase()), 90),
    }));
  const cats = {};
  for (const c of channels) cats[clean(c.category) || 'Uncategorised'] = (cats[clean(c.category) || 'Uncategorised'] || 0) + 1;
  const knownCats = ['Kids', 'Movies', 'Music', 'News', 'Sports', 'Comedy', 'Drama', 'Devotional', 'Education'];
  const gaps = knownCats.filter((c) => !cats[c]);
  return { issues, duplicates, broken, titleProposals, cats, gaps, byChannel };
}

function buildReport(key, snap = {}, taskText = '') {
  const now = snap.now ? new Date(snap.now) : new Date();
  const channels = snap.channels || []; const shows = snap.shows || [];
  const users = snap.users || []; const ads = snap.ads || [];
  const adEvents = snap.adEvents || []; const approvals = snap.approvals || [];
  const alerts = snap.alerts || [];
  if (key === 'content') {
    if (!channels.length) return emptyReport('Content health', 'channels');
    const f = contentFindings(snap);
    return {
      title: 'Content health report', empty: false,
      summary: `${channels.length} channel(s), ${shows.length} show(s). ${f.issues.length} channel(s) need attention, ${f.duplicates.length} duplicate show(s), ${f.broken.length} broken item(s) from link checks.`,
      lines: [
        ...list(f.issues, (i) => `📺 ${i.channel.name}: ${i.problems.join(', ')}`),
        ...list(f.duplicates, (d) => `♊ Duplicate: “${clean(d.show.title, 70)}”`),
        ...list(f.broken, (b) => `🔗 Broken: ${clean(b.title || b.showTitle || b.url || 'show', 80)}`),
        ...(f.gaps.length ? [`🕳️ Category gaps (no channel yet): ${f.gaps.join(', ')}`] : []),
      ],
      proposals: f.titleProposals.map((p) => ({
        kind: 'title_fix', label: `Title: “${clean(p.from, 60)}” → “${clean(p.to, 60)}”`, payload: p,
      })),
      metrics: { channels: channels.length, shows: shows.length, issues: f.issues.length, duplicates: f.duplicates.length, broken: f.broken.length, gaps: f.gaps },
    };
  }
  if (key === 'youtube') {
    const f = contentFindings(snap);
    const queries = (f.gaps.length ? f.gaps : ['Movies', 'Kids', 'Music'])
      .slice(0, 5).map((c) => `${c} best full episodes family friendly`);
    const found = snap.youtubeResults || [];
    return {
      title: 'YouTube discovery proposals', empty: !found.length && !channels.length,
      summary: found.length
        ? `${found.length} legal YouTube result(s) found for review. Nothing has been added — adding shows needs your approval in Studio.`
        : `Discovery plan ready (${queries.length} search(es)). ${snap.youtubeConfigured ? 'Run a specific topic task to fetch live results.' : 'YOUTUBE_API_KEY is not set, so live results cannot be fetched yet — proposals below are search plans only.'}`,
      lines: [
        ...queries.map((q) => `🔎 Search: “${q}”`),
        ...list(found, (r) => `▶️ ${clean(r.title, 80)}${r.viewCount ? ` · ${Number(r.viewCount).toLocaleString('en-GB')} views` : ''}`),
        '⚖️ Legal only: add via Studio/YouTube import for content you have rights to use.',
      ],
      proposals: found.slice(0, 8).map((r) => ({
        kind: 'youtube_show', label: `Consider adding: ${clean(r.title, 70)}`,
        payload: { youtubeVideoId: r.youtubeVideoId || r.id || null, title: r.title, url: r.youtubeUrl || r.url || null },
      })),
      metrics: { queries, results: found.length, gaps: f.gaps },
    };
  }
  if (key === 'creative') {
    const top = [...channels].sort((a, b) => (b.showCount || 0) - (a.showCount || 0))[0];
    const topic = clean(taskText.replace(/banner|thumbnail|poster|trailer|banao|design/gi, ''), 60) || top?.name || 'Telnexa Premium';
    return {
      title: 'Creative drafts', empty: false,
      summary: `3 drafts for “${topic}”. Drafts only — publishing a banner/offer/trailer needs Approval Inbox.`,
      lines: [
        `🖼️ Banner draft: “${topic} — Your TV. Your Channels.” Teal/violet gradient, big title left, TV + phone remote right, CTA “Watch now”.`,
        `🏷️ Offer draft: “Free Trial — Telnexa Premium. Premium channels, background play, ad-free.” CTA “Start Free Trial” → /profile.`,
        `🎬 Trailer draft (15s): logo sting 0-3s → channel posters 3-10s → “${topic} on Telnexa” 10-15s. Use Studio → Channel trailer to render.`,
        ...(top ? [`📌 Based on your channel: ${top.name} (${top.category || 'General'}).`] : ['📌 No channels yet — draft uses Telnexa Premium as the topic.']),
      ],
      proposals: [{
        kind: 'draft_offer', label: `Offer draft (internal, not published): Free Trial — ${topic}`,
        payload: { title: `🎉 Free Trial — ${topic}`, text: 'Premium channels, background play and ad-free viewing on Telnexa.', ctaUrl: '/profile', ctaText: 'Start Free Trial', kind: 'offer' },
      }],
      metrics: { topic, basedOnChannel: top?.name || null },
    };
  }
  if (key === 'social') {
    const picks = shows.slice(0, 7);
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const calendar = days.map((d, i) => {
      const s = picks[i % Math.max(1, picks.length)];
      return {
        day: d,
        idea: s ? `Reel: “${clean(s.title, 60)}” — hook in first 2s, end card “Watch on Telnexa”`
          : 'Reel: phone-remote demo — “Your phone is the remote 📱📺”',
      };
    });
    return {
      title: 'Instagram & social drafts', empty: false,
      summary: 'Captions, reel script and 7-day calendar are DRAFTS only. Nothing was posted — posting needs a connected account + your approval.',
      lines: [
        `✍️ Caption draft: “Your TV. Your channels. Your phone is the remote 📱✨ #Telnexa #SmartTV #FamilyTime”`,
        '🎬 Reel script: 0-2s “TV remote kho gaya?” → 2-6s phone remote tap, channel changes → 6-10s family watching → end “Telnexa — try free”.',
        ...calendar.map((c) => `🗓️ ${c.day}: ${c.idea}`),
      ],
      proposals: [{ kind: 'draft_social', label: 'Caption draft (internal, not posted)', payload: { caption: 'Your TV. Your channels. Your phone is the remote 📱✨ #Telnexa' } }],
      metrics: { calendar, basedOnShows: picks.length },
    };
  }
  if (key === 'ads') {
    if (!ads.length) return emptyReport('Ads report', 'ad campaigns');
    const rows = ads.map((ad) => ({ ad, stats: adsx.statsFor(ad, adEvents) }));
    const totals = rows.reduce((a, r) => ({
      impressions: a.impressions + r.stats.impressions,
      clicks: a.clicks + r.stats.clicks, skips: a.skips + r.stats.skips,
    }), { impressions: 0, clicks: 0, skips: 0 });
    const fraud = adEvents.filter((e) => e.counted === false).length;
    const queue = ads.filter((a) => ['pending_approval', 'pending_payment'].includes(a.status));
    return {
      title: 'Ads performance report', empty: false,
      summary: `${ads.length} campaign(s) · ${totals.impressions} viewable impression(s) · ${totals.clicks} click(s) · CTR ${totals.impressions ? (100 * totals.clicks / totals.impressions).toFixed(2) : 0}% · ${fraud} fraud/duplicate event(s) not counted.`,
      lines: [
        ...list(rows, ({ ad, stats }) => `📣 ${ad.title} (${ad.status}/${ad.paymentStatus}): ${stats.impressions} views, CTR ${stats.ctr}%, CPM ${money(stats.cpmGbp)}, skip ${stats.skipRate}%, spent ${money(stats.spentGbp)}`),
        ...(queue.length ? [`⏳ Moderation queue: ${queue.length} campaign(s) waiting (${queue.map((a) => a.title).slice(0, 4).join(', ')}).`] : ['✅ Moderation queue is empty.']),
        ...(fraud ? [`🛡️ ${fraud} duplicate/fraud event(s) were deduped and not charged.`] : []),
      ],
      proposals: queue.slice(0, 5).map((ad) => ({
        kind: 'approve_ad', label: `Approve/activate ad: ${ad.title}`, payload: { adId: ad.id },
      })),
      metrics: { campaigns: ads.length, ...totals, fraudEvents: fraud, queue: queue.length },
    };
  }
  if (key === 'support') {
    const problems = approvals.filter((a) => a.kind === 'problem' && a.status !== 'done');
    const banned = users.filter((u) => u.banned);
    const unverified = users.filter((u) => !u.emailVerified && u.role === 'user');
    if (!problems.length && !alerts.length && !banned.length) {
      return {
        title: 'Support triage', empty: true,
        summary: `No open problems or alerts. ${unverified.length} unverified user(s) on record. Nothing invented.`,
        lines: unverified.length ? [`✉️ ${unverified.length} user(s) have not verified email — reply draft ready if they ask.`] : [],
        proposals: [], metrics: { problems: 0, alerts: alerts.length, banned: 0, unverified: unverified.length },
      };
    }
    const prio = { urgent: 0, high: 1, normal: 2, low: 3 };
    const sorted = [...problems].sort((a, b) => (prio[a.priority] ?? 2) - (prio[b.priority] ?? 2));
    return {
      title: 'Support triage', empty: false,
      summary: `${problems.length} open problem(s), ${alerts.length} alert(s), ${banned.length} banned user(s), ${unverified.length} unverified user(s).`,
      lines: [
        ...list(sorted, (p) => `🛟 [${p.priority || 'normal'}] ${clean(p.title, 90)}`),
        ...list(alerts, (a) => `⚠️ ${clean(a.title || a.message || a.kind, 90)}`),
        '✍️ Reply draft: “Sorry for the trouble 🙏 We are checking this now and will update you shortly. — Telnexa Support” (draft only, not sent).',
      ],
      proposals: banned.slice(0, 3).map((u) => ({
        kind: 'review_ban', label: `Review banned user ${u.email}`, payload: { userId: u.id, email: u.email },
      })),
      metrics: { problems: problems.length, alerts: alerts.length, banned: banned.length, unverified: unverified.length },
    };
  }
  if (key === 'revenue') {
    const premiumUsers = users.filter((u) => v9.isPremium(u, now));
    const expiring = premiumUsers.filter((u) => {
      const until = v9.premiumStatus(u, now).until;
      return until && new Date(until) - now < 7 * 86400000;
    });
    const expired = users.filter((u) => {
      const st = v9.premiumStatus(u, now);
      return !st.active && st.until && now - new Date(st.until) < 30 * 86400000;
    });
    const invoices = snap.invoices || [];
    const revenue = invoices.reduce((a, i) => a + (Number(i.amountGbp ?? i.amount) || 0), 0);
    const promos = snap.promos || []; const redemptions = snap.promoRedemptions || [];
    const sys = snap.system || {};
    return {
      title: 'Revenue & system watch', empty: false,
      summary: `${premiumUsers.length} premium user(s), ${expiring.length} expiring in 7 days, ${expired.length} recently expired (churn risk). Recorded invoice total ${money(revenue)}.`,
      lines: [
        ...list(expiring, (u) => `⏰ Premium expiring soon: ${u.email}`),
        ...list(expired, (u) => `📉 Recently expired (win-back candidate): ${u.email}`),
        `🎟️ Promo codes: ${promos.length} on record, ${redemptions.length} redemption(s).`,
        `🖥️ System: version ${sys.version || 'unknown'}, DB ${sys.dbMode || 'unknown'}${sys.dbDegraded ? ' — DEGRADED ⚠️' : ' — ok'}, saver ${sys.saver ? 'on' : 'off'}, Stripe ${sys.stripeConfigured ? 'configured' : 'not configured'}.`,
        ...(alerts.length ? list(alerts, (a) => `⚠️ ${clean(a.title || a.message || a.kind, 90)}`, 5) : ['✅ No system alerts on record.']),
      ],
      proposals: expiring.slice(0, 3).map((u) => ({
        kind: 'send_message', label: `Send premium renewal reminder to ${u.email}`,
        payload: { userId: u.id, email: u.email },
      })),
      metrics: {
        premium: premiumUsers.length, expiring7d: expiring.length, expired30d: expired.length,
        invoiceTotalGbp: +revenue.toFixed(2), promos: promos.length, redemptions: redemptions.length,
        system: sys,
      },
    };
  }
  // operations briefing / routing / approval summary
  const pendingApprovals = (snap.aiApprovals || []).filter((a) => a.status === 'pending');
  const problems = approvals.filter((a) => a.kind === 'problem' && a.status !== 'done');
  const queue = ads.filter((a) => ['pending_approval', 'pending_payment'].includes(a.status));
  const f = contentFindings(snap);
  return {
    title: 'Operations briefing', empty: false,
    summary: `${users.length} user(s), ${channels.length} channel(s), ${shows.length} show(s), ${ads.length} ad campaign(s). ${pendingApprovals.length} AI approval(s) waiting, ${problems.length} open problem(s), ${queue.length} ad(s) in moderation/payment queue.`,
    lines: [
      `📺 Content: ${f.issues.length} channel(s) need attention, ${f.duplicates.length} duplicate(s), gaps: ${f.gaps.join(', ') || 'none'}.`,
      `📣 Ads: ${queue.length} waiting. 🛟 Support: ${problems.length} open. ⚠️ Alerts: ${alerts.length}.`,
      ...(pendingApprovals.length
        ? list(pendingApprovals, (a) => `✅ Approval waiting: ${clean(a.label, 90)} (from ${a.employeeName || a.employeeKey})`, 6)
        : ['✅ Approval Inbox is empty.']),
      '🧭 Give me a task like “channel health check karo”, “Instagram calendar banao” or “ads report do” and I will route it.',
    ],
    proposals: [],
    metrics: {
      users: users.length, channels: channels.length, shows: shows.length,
      ads: ads.length, pendingApprovals: pendingApprovals.length,
      problems: problems.length, alerts: alerts.length,
    },
  };
}

/* Optional AI brain: polish a finished real-data report. Fallback = report as-is. */
async function callAiText(prompt, deps = {}) {
  const env = deps.env || process.env;
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (!fetchImpl) return null;
  const timeout = Math.min(20000, Math.max(2000, Number(env.AI_TIMEOUT_MS) || 7000));
  const fetchJson = async (url, opts) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    try {
      const r = await fetchImpl(url, { ...opts, signal: ctrl.signal });
      if (!r.ok) throw new Error(`AI provider HTTP ${r.status}`);
      return await r.json();
    } finally { clearTimeout(t); }
  };
  const system = 'You summarise a Telnexa admin report in 2 short lines. Use ONLY facts in the report. Never invent numbers.';
  try {
    if (env.GEMINI_API_KEY) {
      const model = env.GEMINI_MODEL || 'gemini-3.8-flash';
      const data = await fetchJson(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: `${system}\n${prompt}` }] }] }) },
      );
      const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text).join('').trim();
      if (text) return { text: clean(text, 600), provider: 'gemini' };
    }
    const openAiLike = async (url, key, model, provider) => {
      const data = await fetchJson(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, temperature: 0.3, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] }),
      });
      const text = data.choices?.[0]?.message?.content?.trim();
      return text ? { text: clean(text, 600), provider } : null;
    };
    if (env.GROQ_API_KEY) {
      const out = await openAiLike('https://api.groq.com/openai/v1/chat/completions',
        env.GROQ_API_KEY, env.GROQ_MODEL || 'openai/gpt-oss-120b', 'groq');
      if (out) return out;
    }
    if (env.OPENAI_API_KEY) {
      const base = String(env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
      const out = await openAiLike(`${base}/chat/completions`,
        env.OPENAI_API_KEY, env.OPENAI_MODEL || 'gpt-4o-mini', 'openai');
      if (out) return out;
    }
  } catch { return null; }
  return null;
}

module.exports = {
  EMPLOYEES, SCOPES, AUTONOMY, TASK_STATUSES, employeeDef, defaultProfile,
  normalizeProfile, londonParts, isOnDuty, routeTask, classifyTask,
  autonomyAllows, performanceFor, dailyDue, contentFindings, buildReport,
  callAiText, clean,
};
