'use strict';
/**
 * v10.1 — SetupBox AI (built-in) round two: what-to-watch chat,
 * subtitle languages + VTT/SRT parsing, channel health score,
 * best-time poster, title fixer, duplicate/broken checker helpers,
 * playlist-to-channel grouping and the AI staff scheduler.
 *
 * Deterministic rule-based engine, NO external AI key required.
 * Optional OPENAI_API_KEY / TRANSLATE_API_URL only enhance
 * translation (see aiV101.js); everything here works offline.
 */
const v10 = require('./v10');
const { clean, clampInt, titleCase, detectTopic, generatedLogo } = v10;

/* ---------------- subtitles ---------------- */
const SUBTITLE_LANGS = [
  { code: 'off', label: 'Off' },
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi' },
  { code: 'gu', label: 'Gujarati' },
];
const SUBTITLE_CODES = SUBTITLE_LANGS.map((l) => l.code);
const normalizeSubtitleLang = (v, fallback = 'off') => {
  const code = String(v || '').trim().toLowerCase().slice(0, 5);
  return SUBTITLE_CODES.includes(code) ? code : fallback;
};

const parseCueTime = (s) => {
  const m = String(s || '').trim().match(/(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/);
  if (!m) return null;
  return (Number(m[1] || 0) * 3600) + (Number(m[2]) * 60) + Number(m[3])
    + (Number(m[4].padEnd(3, '0')) / 1000);
};

/** Parse WebVTT or SRT text into cues [{start,end,text}] (seconds). */
function parseSubtitles(text) {
  const src = String(text || '').replace(/\r\n?/g, '\n').slice(0, 2000000);
  const cues = [];
  for (const block of src.split(/\n{2,}/)) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx < 0) continue;
    const [a, b] = lines[timeIdx].split('-->');
    const start = parseCueTime(a);
    const end = parseCueTime(String(b || '').trim().split(/\s+/)[0]);
    if (start == null || end == null || end <= start) continue;
    const cueText = lines.slice(timeIdx + 1).join(' ')
      .replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (cueText) cues.push({ start, end, text: cueText.slice(0, 500) });
    if (cues.length >= 5000) break;
  }
  return cues.sort((x, y) => x.start - y.start);
}

const cueAt = (cues, posSec) => (cues || []).find((c) => posSec >= c.start && posSec < c.end) || null;

/* ---------------- AI title fixer ---------------- */
const CLICKBAIT = /\b(you won'?t believe|shocking|must watch|watch till end|full video|viral video|trending now|best ever|amazing video|don'?t miss|click here|subscribe now|like share subscribe)\b/gi;

function cleanTitle(raw) {
  let t = String(raw || '');
  const changes = [];
  const before = t;
  // Hashtag / mention spam and bracket spam.
  t = t.replace(/(^|\s)[#@][\p{L}\p{N}_]+/gu, ' ');
  t = t.replace(/[\[(][^\])]{0,40}(official|full hd|4k|hd|new|latest|viral|trending)[^\])]{0,20}[\])]/gi, ' ');
  t = t.replace(CLICKBAIT, ' ');
  // Emoji / symbol spam (keep normal letters in every script).
  t = t.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B50}]/gu, ' ');
  // Repeated punctuation and separator clutter.
  t = t.replace(/!{2,}/g, '!').replace(/\?{2,}/g, '?').replace(/\.{3,}/g, '…');
  t = t.replace(/\s*[|•·~_]{1,}\s*/g, ' — ');
  t = t.replace(/\s*-\s*-\s*/g, ' — ');
  t = t.replace(/\s+/g, ' ').replace(/^[\s—–\-|:,.]+|[\s—–\-|:,]+$/g, '').trim();
  // ALL-CAPS shouting -> Title Case (only when mostly caps, Latin).
  const letters = t.replace(/[^A-Za-z]/g, '');
  if (letters.length > 8) {
    const caps = (t.match(/[A-Z]/g) || []).length;
    if (caps / letters.length > 0.7) t = titleCase(t.toLowerCase());
  }
  t = t.replace(/\s+([,.!?])/g, '$1');
  if (t && t !== before.trim()) changes.push('cleaned');
  return { title: clean(t, 300) || clean(before, 300) || 'Untitled show', changes };
}

const EPISODE_RE = /\b(?:ep|episode|part|pt|chapter|ch)\.?\s*[-#:]?\s*(\d{1,4})\b/i;
const TRAILING_NUM_RE = /[\s\-–—:#](\d{1,4})\s*$/;

/**
 * Preview cleaned titles for a channel's shows. Series detection:
 * shows sharing a base title (after stripping episode markers) get
 * "Base — Episode N" numbering in their existing order when numbers
 * are missing/inconsistent.
 */
function titleFixes(shows = []) {
  const rows = (shows || []).map((s, i) => {
    const { title } = cleanTitle(s.title);
    const epMatch = title.match(EPISODE_RE) || title.match(TRAILING_NUM_RE);
    const base = title.replace(EPISODE_RE, ' ').replace(TRAILING_NUM_RE, ' ')
      .replace(/\s+/g, ' ').replace(/[\s—–\-|:,]+$/g, '').trim().toLowerCase();
    return {
      showId: s.id, index: i, from: s.title || '', cleaned: title,
      base, episode: epMatch ? Number(epMatch[1]) : null,
    };
  });
  const groups = new Map();
  for (const r of rows) {
    if (!r.base) continue;
    if (!groups.has(r.base)) groups.set(r.base, []);
    groups.get(r.base).push(r);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const numbered = group.filter((r) => r.episode != null);
    // Only treat as a series when at least one member is numbered or
    // titles are near-identical repeats of the same base.
    if (!numbered.length && group.length < 3) continue;
    const used = new Set(numbered.map((r) => r.episode));
    let next = 1;
    for (const r of group) {
      if (r.episode == null) {
        while (used.has(next)) next += 1;
        r.episode = next; used.add(next); r.assignedEpisode = true;
      }
      const baseTitle = titleCase(r.base) === r.base ? r.base : r.cleaned
        .replace(EPISODE_RE, ' ').replace(TRAILING_NUM_RE, ' ')
        .replace(/\s+/g, ' ').replace(/[\s—–\-|:,]+$/g, '').trim();
      r.cleaned = `${baseTitle} — Episode ${r.episode}`;
    }
  }
  return rows
    .map((r) => ({
      showId: r.showId, from: r.from, to: r.cleaned,
      episode: r.episode, changed: r.cleaned !== String(r.from || '').trim(),
    }))
    .filter((r) => r.changed);
}

/* ---------------- duplicates / broken helpers ---------------- */
const DUP_NOISE = new Set(['official', 'video', 'viral', 'hd', 'full', 'new',
  'latest', 'trending', 'must', 'watch', 'best', 'ever', 'song', 'songs']);
const normTitleKey = (t) => String(t || '').toLowerCase()
  .replace(/#\S+/g, ' ')
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .split(' ').filter((w) => w && !DUP_NOISE.has(w)).join(' ').trim();

/** Duplicate groups: same video id, or near-same title+duration. */
function findDuplicates(shows = []) {
  const groups = [];
  const byVideo = new Map();
  for (const s of shows || []) {
    const vid = s.youtubeVideoId || s.youtube_video_id;
    if (!vid) continue;
    if (!byVideo.has(vid)) byVideo.set(vid, []);
    byVideo.get(vid).push(s);
  }
  const inGroup = new Set();
  for (const [vid, list] of byVideo) {
    if (list.length < 2) continue;
    list.forEach((s) => inGroup.add(s.id));
    groups.push({
      kind: 'same-video', reason: `Same YouTube video (${vid}) added ${list.length} times`,
      keepId: list[0].id,
      shows: list.map((s) => ({ id: s.id, title: s.title, durationSec: s.durationSec ?? null })),
    });
  }
  const byTitle = new Map();
  for (const s of shows || []) {
    if (inGroup.has(s.id)) continue;
    const key = normTitleKey(s.title);
    if (!key) continue;
    if (!byTitle.has(key)) byTitle.set(key, []);
    byTitle.get(key).push(s);
  }
  for (const list of byTitle.values()) {
    if (list.length < 2) continue;
    const durs = list.map((s) => s.durationSec).filter((d) => d != null);
    const closeDurations = durs.length < 2
      || (Math.max(...durs) - Math.min(...durs) <= Math.max(30, Math.max(...durs) * 0.1));
    if (!closeDurations) continue;
    groups.push({
      kind: 'same-title', reason: 'Near-identical title and duration — likely duplicates',
      keepId: list[0].id,
      shows: list.map((s) => ({ id: s.id, title: s.title, durationSec: s.durationSec ?? null })),
    });
  }
  return groups;
}

/* ---------------- channel health score ---------------- */
function channelHealth(channel = {}, shows = [], opts = {}) {
  const now = opts.now ? new Date(opts.now).getTime() : Date.now();
  const list = shows || [];
  const checks = [];
  const add = (key, label, points, max, ok, fix) => checks.push({
    key, label, points: Math.round(points), max, ok: !!ok, fix: ok ? null : fix,
  });

  add('logo', 'Channel logo', channel.logoUrl ? 10 : 0, 10, !!channel.logoUrl, 'add-logo');
  const desc = String(channel.description || '').trim();
  add('description', 'Description', desc.length >= 40 ? 10 : desc.length >= 10 ? 6 : desc ? 3 : 0,
    10, desc.length >= 40, 'ai-description');
  const n = list.length;
  add('shows', 'Enough shows', n >= 20 ? 20 : n >= 10 ? 16 : n >= 5 ? 11 : n >= 1 ? 5 : 0,
    20, n >= 10, 'ai-autofill');

  const dupGroups = findDuplicates(list);
  const dupCount = dupGroups.reduce((sum, g) => sum + g.shows.length - 1, 0);
  add('duplicates', 'No duplicates', Math.max(0, 10 - dupCount * 3), 10, dupCount === 0, 'dedupe');

  const broken = opts.brokenCount ?? list.filter((s) => !(s.youtubeVideoId || s.sourceUrl)).length;
  add('broken', 'No broken shows', Math.max(0, 10 - broken * 4), 10, broken === 0, 'link-check');

  const programming = channel.programmingSettings || channel.programming_settings || {};
  const autoOn = !!(programming.enabled || channel.autoProgramming);
  const scheduled = list.filter((s) => s.scheduleTime).length;
  const gapFree = n > 0 && (autoOn || scheduled >= Math.min(6, n));
  add('schedule', 'Schedule fills the day', autoOn ? 15 : gapFree ? 11 : scheduled ? 6 : 0,
    15, gapFree, 'enable-247');

  const newest = list.reduce((max, s) => {
    const t = new Date(s.autoAddedAt || s.createdAt || 0).getTime();
    return Number.isFinite(t) ? Math.max(max, t) : max;
  }, 0);
  const ageDays = newest ? (now - newest) / 86400000 : 999;
  add('fresh', 'Fresh shows', ageDays <= 7 ? 10 : ageDays <= 30 ? 7 : ageDays <= 90 ? 3 : 0,
    10, ageDays <= 30, 'ai-autofill');

  const hasCategory = !!(channel.category && channel.category !== 'General');
  const tagged = list.filter((s) => s.category).length;
  add('category', 'Category & tags', (hasCategory ? 5 : 0) + (n && tagged / n >= 0.5 ? 5 : tagged ? 2 : 0),
    10, hasCategory && tagged >= Math.ceil(n / 2), 'ai-description');

  const overlay = channel.logoOverlay || channel.logo_overlay || {};
  add('overlay', 'Logo on video', overlay.enabled ? 5 : 0, 5, !!overlay.enabled, 'logo-overlay');

  const score = Math.max(0, Math.min(100, checks.reduce((s, c) => s + c.points, 0)));
  const grade = score >= 85 ? 'Excellent' : score >= 65 ? 'Good' : score >= 45 ? 'Needs work' : 'Poor';
  return {
    channelId: channel.id, name: channel.name, score, grade, checks,
    showCount: n, duplicateCount: dupCount, brokenCount: broken,
    summary: score >= 85
      ? 'This channel looks like a real TV channel. Keep it fresh.'
      : `Biggest wins: ${checks.filter((c) => !c.ok).sort((a, b) => (b.max - b.points) - (a.max - a.points))
        .slice(0, 3).map((c) => c.label.toLowerCase()).join(', ') || 'none'}.`,
  };
}

/* ---------------- best-time poster ---------------- */
const DAYPART_DEFAULTS = {
  Devotional: [6, 19], Kids: [7, 16], News: [7, 18, 21], Comedy: [19, 21],
  Movies: [14, 20], Food: [11, 17], Music: [8, 19], Education: [9, 17],
  Sports: [19], Drama: [20], Documentary: [20], Travel: [18], Gaming: [20],
  Tech: [19], Lifestyle: [7, 18], General: [9, 19, 21],
};

/** Viewing-by-hour chart from analytics events (play + heartbeat). */
function viewingByHour(events = [], hourOf) {
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, plays: 0, watchSeconds: 0, score: 0 }));
  for (const e of events || []) {
    if (!['play', 'heartbeat'].includes(e.type)) continue;
    const d = new Date(e.createdAt);
    if (Number.isNaN(d.getTime())) continue;
    const h = hourOf ? hourOf(d) : d.getUTCHours();
    if (h < 0 || h > 23) continue;
    if (e.type === 'play') hours[h].plays += 1;
    hours[h].watchSeconds += Number(e.seconds) || (e.type === 'heartbeat' ? 30 : 0);
  }
  for (const row of hours) row.score = row.plays * 60 + Math.round(row.watchSeconds / 30);
  return hours;
}

function bestTimes({ category = 'General', events = [], hourOf, shows = [] } = {}) {
  const chart = viewingByHour(events, hourOf);
  const totalPlays = chart.reduce((s, r) => s + r.plays, 0);
  const learning = totalPlays < 20;
  let peakHours;
  if (learning) {
    peakHours = DAYPART_DEFAULTS[category] || DAYPART_DEFAULTS.General;
  } else {
    peakHours = [...chart].filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score).slice(0, 3)
      .map((r) => r.hour).sort((a, b) => a - b);
  }
  const sortedShows = [...(shows || [])]
    .sort((a, b) => (b.durationSec || 0) - (a.durationSec || 0));
  const labelFor = (h) => (h < 9 ? 'Morning' : h < 12 ? 'Late morning' : h < 17 ? 'Afternoon'
    : h < 20 ? 'Evening' : h < 23 ? 'Prime time' : 'Late night');
  return {
    category, learning, totalPlays, chart,
    peakHours,
    suggestions: peakHours.map((h, i) => ({
      time: `${String(h).padStart(2, '0')}:00`,
      label: `${labelFor(h)} peak${learning ? ' (typical for ' + category + ')' : ''}`,
      showId: sortedShows[i % Math.max(1, sortedShows.length)]?.id || null,
      showTitle: sortedShows[i % Math.max(1, sortedShows.length)]?.title || null,
    })),
    note: learning
      ? 'Still learning from your viewers — using typical best times for this category. Suggestions sharpen as watch data grows.'
      : `Learned from ${totalPlays} plays on this channel/category. Applying pins shows at the peak hours; 24/7 fills the rest.`,
  };
}

/* ---------------- AI what-to-watch chat ---------------- */
const HINGLISH = [
  [/bachon|bachcho|bacchon|kids ke liye/i, 'kids cartoon'],
  [/bhajan|aarti|pooja|puja|mandir/i, 'devotional bhajan'],
  [/hasna|hansi|funny|comedy/i, 'comedy funny'],
  [/gaana|gana|songs|music/i, 'music songs'],
  [/khana|recipe|banana hai/i, 'food recipes'],
  [/cricket|match/i, 'cricket sports'],
  [/film|movie/i, 'movies'],
  [/padhai|seekhna|learn/i, 'education learn'],
  [/halka|light|relax|shaant|shant/i, 'light relaxing'],
  [/parivaar|parivar|family/i, 'family'],
  [/raat|night/i, 'night'],
  [/subah|morning/i, 'morning'],
  [/shaam|sham|evening/i, 'evening'],
];

/**
 * Parse a what-to-watch message (+ earlier context for follow-ups
 * like "shorter", "gujarati only", "not comedy").
 */
function parseWatchRequest(message, context = {}) {
  const raw = clean(message, 300);
  let text = raw.toLowerCase();
  for (const [re, add] of HINGLISH) if (re.test(text)) text += ` ${add}`;
  const intent = {
    language: context.language || null,
    category: context.category || null,
    mood: context.mood || null,
    audience: context.audience || null,
    maxDurationSec: context.maxDurationSec || null,
    exclude: [...(context.exclude || [])],
    keywords: [],
    refinement: null,
  };
  // Follow-up refinements first.
  if (/\b(shorter|short|chota|chhota|kam time|quick)\b/.test(text)) {
    intent.maxDurationSec = intent.maxDurationSec
      ? Math.max(300, Math.round(intent.maxDurationSec / 2)) : 1800;
    intent.refinement = 'shorter shows';
  }
  if (/\b(longer|long|lamba|movie length)\b/.test(text)) {
    intent.maxDurationSec = null; intent.minDurationSec = 2700;
    intent.refinement = 'longer shows';
  }
  const notMatch = text.match(/\b(?:not|no|nahi|mat)\s+([a-z]+)/);
  if (notMatch) {
    const topic = detectTopic(notMatch[1]);
    if (topic.category !== 'General') {
      intent.exclude = [...new Set([...intent.exclude, topic.category])];
      if (intent.category === topic.category) intent.category = null;
      intent.refinement = `no ${topic.category.toLowerCase()}`;
    }
  }
  const topic = detectTopic(text);
  if (topic.language) intent.language = topic.language;
  if (/\bonly\b/.test(text) && topic.language) intent.languageOnly = true;
  if (topic.category !== 'General' && !intent.exclude.includes(topic.category)) {
    intent.category = topic.category;
  }
  if (topic.mood) intent.mood = topic.mood;
  if (topic.audience && topic.audience !== 'everyone') intent.audience = topic.audience;
  if (/\b(light|halka|easy|relax)\b/.test(text)) intent.mood = intent.mood || 'night';
  intent.keywords = topic.keywords.filter((k) => !['shorter', 'longer', 'only', 'not'].includes(k));
  intent.raw = raw;
  return intent;
}

const CATEGORY_TIME_FIT = {
  Devotional: [5, 6, 7, 18, 19], Kids: [7, 8, 16, 17], News: [7, 8, 18, 21],
  Comedy: [19, 20, 21], Movies: [14, 20, 21], Food: [11, 17, 18],
  Music: [8, 9, 19, 20], Education: [9, 10, 17], Sports: [19, 20],
  Drama: [20, 21], Lifestyle: [6, 7, 18], Documentary: [20, 21],
};

/**
 * Rank picks from the user's line-up + Store. channels: [{channel,
 * shows, inLineup}] — returns picks with reasons + reply text.
 */
function rankWatch({ channels = [], intent = {}, hour = null, limit = 6 } = {}) {
  const picks = [];
  for (const entry of channels || []) {
    const c = entry.channel || entry;
    const shows = entry.shows || c.shows || [];
    if (intent.category && c.category && intent.exclude?.includes(c.category)) continue;
    for (const s of shows) {
      const cat = s.category || c.category || 'General';
      if (intent.exclude?.includes(cat)) continue;
      if (intent.maxDurationSec && s.durationSec && s.durationSec > intent.maxDurationSec) continue;
      if (intent.minDurationSec && s.durationSec && s.durationSec < intent.minDurationSec) continue;
      const hay = `${s.title} ${s.description || ''} ${c.name} ${c.description || ''}`.toLowerCase();
      let score = entry.inLineup ? 4 : 1;
      const why = [];
      if (intent.category && cat === intent.category) { score += 8; why.push(`${cat.toLowerCase()} like you asked`); }
      if (intent.language && hay.includes(intent.language)) { score += 6; why.push(`in ${titleCase(intent.language)}`); }
      else if (intent.languageOnly) continue;
      for (const k of intent.keywords || []) if (k.length > 2 && hay.includes(k)) score += 2;
      if (intent.audience === 'kids' && cat === 'Kids') { score += 6; why.push('made for kids'); }
      if (intent.audience === 'family' && ['Kids', 'Comedy', 'Movies', 'Music', 'Devotional'].includes(cat)) {
        score += 3; why.push('good for the whole family');
      }
      if (hour != null && (CATEGORY_TIME_FIT[cat] || []).includes(hour)) {
        score += 3; why.push('perfect for this time of day');
      }
      if (intent.mood && hay.includes(intent.mood)) score += 2;
      if (s.durationSec && s.durationSec >= 600 && s.durationSec <= 3600) score += 1;
      if (entry.inLineup) why.push('already in your line-up');
      else why.push('from the Store — add it in one tap');
      picks.push({
        channel: c, show: s, score, inLineup: !!entry.inLineup,
        why: `Because it's ${[...new Set(why)].slice(0, 3).join(', ')}.`,
      });
    }
  }
  picks.sort((a, b) => b.score - a.score);
  // Variety: at most 2 picks per channel.
  const perChannel = new Map(); const out = [];
  for (const p of picks) {
    const n = perChannel.get(p.channel.id) || 0;
    if (n >= 2) continue;
    perChannel.set(p.channel.id, n + 1);
    out.push(p);
    if (out.length >= limit) break;
  }
  const bits = [];
  if (intent.refinement) bits.push(`Got it — ${intent.refinement}.`);
  if (intent.category) bits.push(`Here are ${intent.category.toLowerCase()} picks`);
  else bits.push('Here are some picks');
  if (intent.language) bits.push(`in ${titleCase(intent.language)}`);
  if (intent.audience === 'family') bits.push('for the family');
  if (intent.audience === 'kids') bits.push('for the kids');
  const reply = out.length
    ? `${bits.join(' ')} — tap Watch live, or say "shorter" / "not comedy" to refine.`
    : 'Nothing matched that yet. Try "comedy", "bachon ke liye cartoon" or "devotional morning" — or add channels from the Store first.';
  return { picks: out, reply };
}

/* ---------------- playlist-to-channel grouping ---------------- */
/** Group imported videos into themed channel proposals. */
function groupVideos(videos = []) {
  const seen = new Set();
  const list = [];
  for (const v of videos || []) {
    const videoId = v.videoId || v.youtube_video_id || v.youtubeVideoId;
    if (!videoId || seen.has(videoId)) continue;
    seen.add(videoId);
    list.push({ ...v, videoId });
  }
  const buckets = new Map();
  for (const v of list) {
    const topic = detectTopic(v.title || '');
    const lang = topic.language || 'any';
    const dur = v.durationSec ?? v.duration_sec ?? null;
    const lengthBand = dur != null && dur < 300 ? 'shorts' : dur != null && dur > 2700 ? 'long' : 'standard';
    const key = `${topic.category}|${lang}|${lengthBand === 'shorts' ? 'shorts' : 'main'}`;
    if (!buckets.has(key)) {
      buckets.set(key, { category: topic.category, language: topic.language, lengthBand, videos: [] });
    }
    buckets.get(key).videos.push(v);
  }
  // Merge tiny buckets (<3) into the biggest bucket of same category,
  // else a Mixed bucket, so proposals are real channels not fragments.
  const sorted = [...buckets.values()].sort((a, b) => b.videos.length - a.videos.length);
  const proposals = [];
  const leftovers = [];
  for (const b of sorted) {
    if (b.videos.length >= 3 || sorted.length === 1) proposals.push(b);
    else leftovers.push(...b.videos);
  }
  if (leftovers.length) {
    const mixed = proposals.find((p) => p.category === 'General') || proposals[0];
    if (mixed && leftovers.length < 3) mixed.videos.push(...leftovers);
    else proposals.push({ category: 'General', language: null, lengthBand: 'standard', videos: leftovers });
  }
  return proposals.slice(0, 8).map((b) => {
    const langLabel = b.language ? titleCase(b.language) : '';
    const base = b.category === 'General' ? 'Mixed Picks' : b.category;
    const name = clean([langLabel, base, b.lengthBand === 'shorts' ? 'Shorts' : 'TV']
      .filter(Boolean).join(' '), 60);
    return {
      name,
      description: `${name} — ${b.videos.length} shows grouped by SetupBox AI`
        + `${langLabel ? ` in ${langLabel}` : ''}, playing 24/7.`,
      category: b.category, language: b.language,
      logoUrl: generatedLogo(name, b.category),
      videos: b.videos.map((v) => ({
        videoId: v.videoId,
        title: clean(v.title, 300) || 'Untitled show',
        thumbnail: v.thumbnail || v.posterUrl || `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`,
        durationSec: v.durationSec ?? v.duration_sec ?? null,
        channelTitle: v.channelTitle || v.channel_title || '',
      })),
    };
  });
}

/* ---------------- AI staff scheduler ---------------- */
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_LABELS = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };

/**
 * Availability: { mon: {available:true,start:'09:00',end:'17:00'}, ... }
 * Missing day = available with default shift (so existing staff work
 * without setup); explicit available:false blocks the day.
 */
function normalizeAvailability(input) {
  const src = (input && typeof input === 'object') ? input : {};
  const out = {};
  for (const day of DAYS) {
    const d = src[day] || {};
    out[day] = {
      available: d.available !== false,
      start: /^\d{2}:\d{2}$/.test(d.start || '') ? d.start : '09:00',
      end: /^\d{2}:\d{2}$/.test(d.end || '') ? d.end : '17:00',
    };
    if (out[day].end <= out[day].start) out[day].end = '17:00';
  }
  return out;
}

const dayKeyOf = (dateStr) => {
  const d = new Date(`${dateStr}T00:00:00Z`);
  return DAYS[(d.getUTCDay() + 6) % 7];
};
const shiftHours = (start, end) => {
  const [sh, sm] = String(start).split(':').map(Number);
  const [eh, em] = String(end).split(':').map(Number);
  return Math.max(0, (eh * 60 + em - sh * 60 - sm) / 60);
};

/**
 * Greedy fair rota generator. staff: [{id,name,availability}],
 * dates: ['YYYY-MM-DD' x7], leave: [{userId,startDate,endDate,status}],
 * holidays: [{date,name}], minStaff per date (map or number),
 * demand: {date: extraStaff} from busy-hour analytics.
 */
function generateRota({
  staff = [], dates = [], leave = [], holidays = [],
  minStaff = 2, maxHoursPerWeek = 40, demand = {}, shiftRole = '',
} = {}) {
  const holidayDates = new Set((holidays || []).map((h) => h.date));
  const onLeave = (userId, date) => (leave || []).some((l) => l.userId === userId
    && l.status === 'approved' && l.startDate <= date && date <= l.endDate);
  const hours = new Map(staff.map((s) => [s.id, 0]));
  const weekendShifts = new Map(staff.map((s) => [s.id, 0]));
  const shifts = []; const warnings = []; const conflicts = [];

  for (const date of dates) {
    const day = dayKeyOf(date);
    const isWeekend = day === 'sat' || day === 'sun';
    const isHoliday = holidayDates.has(date);
    let needed = typeof minStaff === 'object' ? (minStaff[date] ?? 2) : minStaff;
    needed = clampInt(needed, 0, 50, 2) + clampInt(demand[date], 0, 10, 0);
    if (isHoliday) needed = Math.max(0, Math.ceil(needed / 2));
    if (!needed) continue;
    const candidates = staff
      .map((s) => ({ s, avail: normalizeAvailability(s.availability)[day] }))
      .filter(({ s, avail }) => {
        if (!avail.available) return false;
        if (onLeave(s.id, date)) return false;
        const h = shiftHours(avail.start, avail.end);
        return hours.get(s.id) + h <= maxHoursPerWeek;
      })
      .sort((a, b) => {
        // Fairness: fewest hours first, then fewest weekend shifts.
        const dh = hours.get(a.s.id) - hours.get(b.s.id);
        if (dh) return dh;
        return weekendShifts.get(a.s.id) - weekendShifts.get(b.s.id);
      });
    const picked = candidates.slice(0, needed);
    for (const { s, avail } of picked) {
      shifts.push({
        userId: s.id, userName: s.name || s.email || '', date,
        start: avail.start, end: avail.end, role: shiftRole || '',
        notes: isHoliday ? 'Holiday cover (AI rota)' : 'AI rota',
        hours: shiftHours(avail.start, avail.end),
      });
      hours.set(s.id, hours.get(s.id) + shiftHours(avail.start, avail.end));
      if (isWeekend) weekendShifts.set(s.id, weekendShifts.get(s.id) + 1);
    }
    if (picked.length < needed) {
      warnings.push({
        date, needed, scheduled: picked.length,
        message: `${date}: only ${picked.length}/${needed} staff available`
          + `${isHoliday ? ' (holiday)' : ''} — check leave/availability or lower min staff.`,
      });
    }
    for (const s of staff) {
      if (onLeave(s.id, date) && normalizeAvailability(s.availability)[day].available) {
        conflicts.push({ date, userId: s.id, userName: s.name || '', reason: 'On approved leave — not scheduled' });
      }
    }
  }
  const summary = staff.map((s) => ({
    userId: s.id, userName: s.name || s.email || '',
    hours: Math.round(hours.get(s.id) * 10) / 10,
    shifts: shifts.filter((x) => x.userId === s.id).length,
    weekendShifts: weekendShifts.get(s.id),
  })).sort((a, b) => b.hours - a.hours);
  return { shifts, warnings, conflicts, summary };
}

/** Extra staff demand per date from viewing analytics (busy days). */
function demandFromEvents(events = [], dates = []) {
  const byDow = Array(7).fill(0);
  for (const e of events || []) {
    if (e.type !== 'play') continue;
    const d = new Date(e.createdAt);
    if (!Number.isNaN(d.getTime())) byDow[(d.getUTCDay() + 6) % 7] += 1;
  }
  const avg = byDow.reduce((a, b) => a + b, 0) / 7;
  const out = {};
  if (avg < 5) return out; // not enough data — no fake demand
  for (const date of dates) {
    const dow = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
    if (byDow[dow] > avg * 1.5) out[date] = 1;
  }
  return out;
}

module.exports = {
  SUBTITLE_LANGS, SUBTITLE_CODES, normalizeSubtitleLang,
  parseSubtitles, cueAt,
  cleanTitle, titleFixes,
  findDuplicates, normTitleKey,
  channelHealth, viewingByHour, bestTimes, DAYPART_DEFAULTS,
  parseWatchRequest, rankWatch,
  groupVideos,
  DAYS, DAY_LABELS, normalizeAvailability, dayKeyOf, shiftHours,
  generateRota, demandFromEvents,
};
