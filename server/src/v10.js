'use strict';
/**
 * v10 — SetupBox AI (built-in smart engine), uploader role,
 * notification controls and exact volume maths.
 *
 * The AI here is a deterministic rule-based engine: topic expansion,
 * keyword/category/language detection, ranking and template writing.
 * It needs NO external AI key. If OPENAI_API_KEY (or a compatible
 * endpoint) is configured, aiV10.js may use it only to polish channel
 * names/descriptions, and always falls back to this engine. The UI
 * labels it honestly as "SetupBox AI (built-in)".
 */

const clampInt = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};
const clean = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const titleCase = (s) => String(s || '').replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());

/* ---------------- exact volume (single source of truth) ----------------
 * Volume is ALWAYS an integer 0..100. The old code stored floats from
 * slider commands (e.g. 37.4829), let volumeDown land on 0 without
 * muting, and unmute/volume-up disagreed about the remembered level,
 * so remote, TV OSD and the player drifted apart. Every surface now
 * consumes applyVolumeCommand / normalizeVolumeState. */
const VOLUME_STEP = 5;
const normalizeVolume = (v, fallback = 50) => clampInt(v, 0, 100, fallback);

function normalizeVolumeState(state = {}) {
  const volume = normalizeVolume(state.volume, 50);
  const prevVolume = state.prevVolume == null ? null
    : clampInt(state.prevVolume, 1, 100, null);
  return {
    volume,
    muted: !!state.muted || volume === 0,
    prevVolume: prevVolume || (volume > 0 ? volume : 50),
  };
}

/** Returns { volume, muted, prevVolume } for a volume command. */
function applyVolumeCommand(current = {}, cmd = {}) {
  const cur = normalizeVolumeState(current);
  switch (cmd.type) {
    case 'volume': {
      const volume = normalizeVolume(cmd.volume, cur.volume);
      return { volume, muted: volume === 0, prevVolume: volume > 0 ? volume : cur.prevVolume };
    }
    case 'volumeUp': {
      // Unmute via volume-up: restore the remembered level, then step.
      const base = cur.muted ? cur.prevVolume : cur.volume;
      const volume = Math.min(100, base + VOLUME_STEP);
      return { volume, muted: false, prevVolume: volume };
    }
    case 'volumeDown': {
      const base = cur.muted ? cur.prevVolume : cur.volume;
      const volume = Math.max(0, base - VOLUME_STEP);
      return {
        volume,
        muted: volume === 0,
        prevVolume: volume > 0 ? volume : base,
      };
    }
    case 'mute':
      return { volume: cur.volume, muted: true, prevVolume: cur.volume > 0 ? cur.volume : cur.prevVolume };
    case 'unmute': {
      const volume = cur.volume > 0 ? cur.volume : cur.prevVolume;
      return { volume, muted: false, prevVolume: volume };
    }
    case 'toggleMute':
      return applyVolumeCommand(cur, { type: cur.muted ? 'unmute' : 'mute' });
    default:
      return cur;
  }
}

/* ---------------- notification preferences ----------------
 * Master switch overrides everything; a per-channel OFF overrides the
 * per-type switch. Legacy prefs ({newUploads,reminders,announcements})
 * migrate forward with defaults for the new types. */
const NOTIF_TYPES = ['newUploads', 'reminders', 'announcements', 'offers', 'aiAdds'];
const defaultNotificationPrefs = () => ({
  master: true,
  newUploads: true, reminders: true, announcements: true,
  offers: true, aiAdds: true,
  channels: {}, // channelId -> false (off) ; absence = on
});

function normalizeNotificationPrefs(input, current) {
  const out = defaultNotificationPrefs();
  for (const src of [current, input]) {
    if (!src || typeof src !== 'object') continue;
    if (src.master !== undefined) out.master = !!src.master;
    if (src.all !== undefined) out.master = !!src.all;
    for (const k of NOTIF_TYPES) if (src[k] !== undefined) out[k] = !!src[k];
    const chans = src.channels && typeof src.channels === 'object' ? src.channels : null;
    if (chans) {
      for (const [cid, v] of Object.entries(chans).slice(0, 500)) {
        if (v === false) out.channels[String(cid).slice(0, 80)] = false;
        else if (v === true) delete out.channels[String(cid).slice(0, 80)];
      }
    }
  }
  return out;
}

/** Should this user be notified? type = one of NOTIF_TYPES (or null). */
function shouldNotify(prefsInput, type = null, channelId = null) {
  const prefs = normalizeNotificationPrefs(prefsInput);
  if (!prefs.master) return false;
  if (channelId && prefs.channels[channelId] === false) return false;
  if (type && NOTIF_TYPES.includes(type) && !prefs[type]) return false;
  return true;
}

/* ---------------- uploader role ----------------
 * Stored in staffMeta.uploader: { status: 'approved'|'pending'|'revoked',
 * since, source }. Staff/admin are always uploaders. Existing channel
 * owners/editors are grandfathered (checked by caller with memberships). */
function uploaderStatus(user, memberships = []) {
  if (!user) return 'none';
  if (['super_admin', 'admin', 'employee'].includes(user.role)) return 'approved';
  const meta = user.staffMeta?.uploader;
  if (meta?.status === 'approved') return 'approved';
  if ((memberships || []).some((m) => ['owner', 'editor'].includes(m.role || m.myRole))) {
    return 'approved'; // grandfathered: never lose your own channels
  }
  if (meta?.status === 'pending') return 'pending';
  if (meta?.status === 'revoked') return 'revoked';
  return 'none';
}
const isUploader = (user, memberships) => uploaderStatus(user, memberships) === 'approved';

/* ---------------- AI topic understanding ---------------- */
const LANGUAGES = {
  gujarati: { label: 'Gujarati', terms: ['gujarati', 'ગુજરાતી'] },
  hindi: { label: 'Hindi', terms: ['hindi', 'हिंदी'] },
  punjabi: { label: 'Punjabi', terms: ['punjabi', 'ਪੰਜਾਬੀ'] },
  marathi: { label: 'Marathi', terms: ['marathi'] },
  tamil: { label: 'Tamil', terms: ['tamil'] },
  telugu: { label: 'Telugu', terms: ['telugu'] },
  bengali: { label: 'Bengali', terms: ['bengali', 'bangla'] },
  english: { label: 'English', terms: ['english'] },
};
const CATEGORY_HINTS = [
  ['Devotional', ['bhajan', 'aarti', 'kirtan', 'mantra', 'temple', 'devotional', 'satsang', 'chalisa', 'namaz', 'quran', 'gospel', 'prayer', 'darshan']],
  ['Kids', ['kids', 'cartoon', 'children', 'nursery', 'rhymes', 'baby', 'animated stories']],
  ['Comedy', ['comedy', 'funny', 'standup', 'stand-up', 'jokes', 'hasya']],
  ['Music', ['music', 'songs', 'song', 'playlist', 'lofi', 'lo-fi', 'jazz', 'garba', 'dandiya', 'qawwali', 'ghazal', 'dj', 'hits']],
  ['Movies', ['movie', 'movies', 'film', 'cinema']],
  ['News', ['news', 'headlines', 'samachar']],
  ['Food', ['recipe', 'recipes', 'cooking', 'food', 'kitchen', 'chef']],
  ['Education', ['learn', 'education', 'tutorial', 'study', 'exam', 'maths', 'english speaking', 'coding']],
  ['Sports', ['cricket', 'football', 'sports', 'ipl', 'match']],
  ['Drama', ['drama', 'serial', 'soap', 'natak']],
  ['Documentary', ['documentary', 'nature', 'wildlife', 'history', 'science']],
  ['Travel', ['travel', 'tour', 'vlog', 'places']],
  ['Gaming', ['gaming', 'gameplay', 'esports']],
  ['Tech', ['tech', 'gadgets', 'phone review', 'technology']],
  ['Lifestyle', ['yoga', 'fitness', 'workout', 'health', 'meditation', 'morning routine']],
];
const MOODS = {
  morning: ['morning', 'subah', 'sunrise', 'fresh start'],
  evening: ['evening', 'shaam', 'sunset'],
  night: ['night', 'raat', 'sleep', 'relaxing', 'calm', 'peaceful'],
  party: ['party', 'dance', 'celebration', 'festival'],
  family: ['family', 'kids', 'children', 'sabke liye'],
};
const STOP = new Set(['a', 'an', 'the', 'for', 'of', 'and', 'with', 'channel', 'tv', 'videos', 'video', 'shows', 'show', 'please', 'make', 'create', 'add', 'some', 'me', 'my', 'i', 'want', 'ke', 'ka', 'ki', 'hai', 'chahiye', 'wala', 'wali']);

function detectTopic(idea, opts = {}) {
  const text = clean(idea, 200).toLowerCase();
  let language = clean(opts.language, 30).toLowerCase() || null;
  if (!language || language === 'auto') {
    language = Object.keys(LANGUAGES).find((k) => text.includes(k)) || null;
  }
  if (language && !LANGUAGES[language]) language = null;
  let category = clean(opts.category, 40) || null;
  if (!category) {
    const hit = CATEGORY_HINTS.find(([, words]) => words.some((w) => text.includes(w)));
    category = hit ? hit[0] : 'General';
  }
  let mood = clean(opts.mood, 30).toLowerCase() || null;
  if (!mood || mood === 'auto') {
    mood = Object.keys(MOODS).find((k) => MOODS[k].some((w) => text.includes(w))) || null;
  }
  const audience = clean(opts.audience, 30).toLowerCase()
    || (category === 'Kids' ? 'kids' : text.includes('family') ? 'family' : 'everyone');
  const keywords = [...new Set(text.replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w)))].slice(0, 8);
  return { idea: clean(idea, 200), language, category, mood, audience, keywords };
}

/** Expand an idea into several YouTube search queries (best first). */
function expandQueries(topic) {
  const lang = topic.language ? LANGUAGES[topic.language].label : '';
  const core = topic.keywords.filter((k) => k !== topic.language).join(' ')
    || topic.idea;
  const base = [lang, core].filter(Boolean).join(' ').trim();
  const queries = [base];
  const catWords = {
    Devotional: ['bhajan aarti', 'devotional songs', 'morning bhajan'],
    Kids: ['cartoon stories', 'nursery rhymes', 'kids songs'],
    Comedy: ['comedy scenes', 'stand up comedy', 'funny videos'],
    Music: ['songs playlist', 'hits songs', 'music videos'],
    Food: ['recipes', 'cooking recipes'],
    News: ['news live', 'top headlines'],
    Movies: ['full movie', 'movies'],
    Education: ['tutorial', 'learn'],
    Sports: ['highlights', 'best moments'],
    Drama: ['drama episodes', 'serial'],
    Documentary: ['documentary', 'documentary film'],
    Lifestyle: ['yoga workout', 'meditation'],
  }[topic.category] || [];
  for (const w of catWords) {
    const q = [lang, core.includes(w.split(' ')[0]) ? core : `${core} ${w}`].filter(Boolean).join(' ');
    if (!queries.includes(q)) queries.push(q);
  }
  if (topic.mood && !base.includes(topic.mood)) queries.push(`${base} ${topic.mood}`);
  return queries.slice(0, 5);
}

const LOGO_PALETTES = [
  ['#0b3b4a', '#14b8a6', '#f59e0b'], ['#1e1b4b', '#7c3aed', '#22d3ee'],
  ['#3b0764', '#db2777', '#fbbf24'], ['#052e16', '#22c55e', '#a3e635'],
  ['#431407', '#ea580c', '#facc15'], ['#111827', '#38bdf8', '#818cf8'],
  ['#500724', '#f43f5e', '#fda4af'], ['#042f2e', '#2dd4bf', '#fde68a'],
];
function hashStr(s) {
  let h = 2166136261;
  for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return Math.abs(h);
}
/** Generated channel logo: inline SVG data URL, no external service. */
function generatedLogo(name, category = '') {
  const words = clean(name, 60).split(/\s+/).filter(Boolean);
  const initials = (words.slice(0, 2).map((w) => w[0]).join('') || 'S').toUpperCase();
  const [bg, mid, accent] = LOGO_PALETTES[hashStr(name + category) % LOGO_PALETTES.length];
  const esc = (s) => s.replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">`
    + `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">`
    + `<stop offset="0" stop-color="${bg}"/><stop offset="1" stop-color="${mid}"/></linearGradient></defs>`
    + `<rect width="512" height="512" rx="96" fill="url(#g)"/>`
    + `<circle cx="400" cy="96" r="120" fill="${accent}" opacity="0.35"/>`
    + `<circle cx="80" cy="440" r="90" fill="${accent}" opacity="0.22"/>`
    + `<text x="256" y="300" font-family="Arial,Helvetica,sans-serif" font-size="190" font-weight="800" fill="#ffffff" text-anchor="middle">${esc(initials)}</text>`
    + `<rect x="156" y="348" width="200" height="14" rx="7" fill="${accent}"/>`
    + `</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function planChannel(idea, opts = {}) {
  const topic = detectTopic(idea, opts);
  const langLabel = topic.language ? LANGUAGES[topic.language].label : '';
  const coreWords = topic.keywords.filter((k) => k !== topic.language);
  const core = titleCase(coreWords.join(' ')) || titleCase(topic.idea) || 'My Channel';
  const suffix = {
    Devotional: 'Bhakti', Kids: 'Kids TV', Comedy: 'Comedy', Music: 'Music',
    News: 'News', Food: 'Kitchen', Movies: 'Movies', Sports: 'Sports',
  }[topic.category];
  let name = clean(opts.name, 80);
  if (!name) {
    name = [langLabel && !core.toLowerCase().includes(langLabel.toLowerCase()) ? langLabel : '', core]
      .filter(Boolean).join(' ');
    if (suffix && name.split(' ').length <= 2 && !name.toLowerCase().includes(suffix.toLowerCase().split(' ')[0])) {
      name = `${name} ${suffix}`;
    }
    if (topic.mood === 'morning' && !/morning/i.test(name)) name = `${name} Morning`;
    name = clean(name, 60);
  }
  const moodLine = topic.mood ? ` Perfect for ${topic.mood} viewing.` : '';
  const description = clean(opts.description, 400) || (
    `${name} — a 24/7 ${topic.category.toLowerCase()} channel`
    + `${langLabel ? ` in ${langLabel}` : ''} for ${topic.audience}, `
    + `auto-programmed by SetupBox AI from the best matching videos.${moodLine}`
  );
  return {
    topic, name, description, category: topic.category,
    logoUrl: generatedLogo(name, topic.category),
    queries: expandQueries(topic),
    tags: [...new Set([...topic.keywords, topic.category.toLowerCase(), langLabel.toLowerCase(), topic.mood].filter(Boolean))].slice(0, 10),
  };
}

/** Rank/filter YouTube results for a topic. Pure + testable. */
function rankShows(results, topic, opts = {}) {
  const minDurationSec = clampInt(opts.minDurationSec, 0, 86400, 0);
  const skipShorts = opts.skipShorts !== false;
  const seen = new Set(opts.excludeVideoIds || []);
  const words = new Set([...(topic?.keywords || []), ...(topic?.idea || '').toLowerCase().split(/\s+/)].filter((w) => w.length > 2));
  const scored = [];
  for (const r of results || []) {
    const videoId = r.videoId || r.youtube_video_id || r.youtubeVideoId;
    if (!videoId || seen.has(videoId)) continue;
    seen.add(videoId);
    const dur = r.durationSec ?? r.duration_sec ?? null;
    if (skipShorts && dur != null && dur > 0 && dur < 75) continue;
    if (minDurationSec && dur != null && dur < minDurationSec) continue;
    if (opts.skipLive !== false && /\b(live|premiere|streaming now)\b/i.test(r.title || '')) continue;
    const title = String(r.title || '').toLowerCase();
    let score = 0;
    for (const w of words) if (title.includes(w)) score += 3;
    if (topic?.language && title.includes(topic.language)) score += 2;
    if (dur != null) {
      if (dur >= 180 && dur <= 3600) score += 2;
      else if (dur > 3600) score += 1;
    }
    if (r.thumbnail) score += 1;
    scored.push({ ...r, videoId, durationSec: dur, aiScore: score });
  }
  // Duration-aware ordering: best matches first, then alternate
  // long/short so the 24/7 schedule feels varied, not clumped.
  scored.sort((a, b) => b.aiScore - a.aiScore || (b.durationSec || 0) - (a.durationSec || 0));
  const limit = clampInt(opts.limit, 1, 100, 24);
  const picked = scored.slice(0, limit);
  const long = picked.filter((s) => (s.durationSec || 0) >= 900);
  const short = picked.filter((s) => (s.durationSec || 0) < 900);
  const ordered = [];
  while (long.length || short.length) {
    if (long.length) ordered.push(long.shift());
    if (short.length) ordered.push(short.shift());
    if (short.length) ordered.push(short.shift());
  }
  return ordered;
}

/* ---------------- AI extras ---------------- */
function describeChannel({ name, category, language, shows = [] } = {}) {
  const titles = shows.slice(0, 3).map((s) => s.title).filter(Boolean);
  const description = `${clean(name, 60) || 'This channel'} brings you ${String(category || 'great').toLowerCase()}`
    + `${language ? ` in ${language}` : ''} around the clock`
    + `${titles.length ? ` — featuring ${titles.join(', ')}` : ''}. `
    + 'Tune in any time: the guide always shows what is on now and next.';
  const tags = [...new Set([category, language, ...String(name || '').toLowerCase().split(/\s+/)].filter(Boolean))]
    .map((t) => String(t).toLowerCase()).slice(0, 10);
  return { description: clean(description, 400), tags };
}

function writeAnnouncement({ topic, tone = 'friendly', kind = 'announcement' } = {}) {
  const t = clean(topic, 160) || 'something new on SetupBox';
  const templates = {
    friendly: {
      title: `Good news: ${t}`,
      body: `Hi everyone! ${titleCase(t)} is here on SetupBox. Open the app, check the guide, and enjoy — tell us what you think!`,
    },
    exciting: {
      title: `It's here: ${t}!`,
      body: `Big moment — ${t} has landed on SetupBox. Don't miss it: open your guide now and start watching!`,
    },
    formal: {
      title: `Announcement: ${t}`,
      body: `We are pleased to announce ${t} on SetupBox. It is available now for all users. Thank you for watching with us.`,
    },
    offer: {
      title: `Special offer: ${t}`,
      body: `For a limited time: ${t}. Open SetupBox today to claim it before it ends!`,
    },
  };
  const key = kind === 'offer' ? 'offer' : (templates[tone] ? tone : 'friendly');
  return { ...templates[key], ctaLabel: kind === 'offer' ? 'Claim offer' : 'Open SetupBox' };
}

function scheduleOptimiser({ category, shows = [] } = {}) {
  const slots = {
    Devotional: [['06:00', 'Morning aarti / bhajan'], ['19:00', 'Evening bhajan']],
    Kids: [['07:00', 'Morning cartoons'], ['16:00', 'After-school shows']],
    News: [['07:00', 'Morning headlines'], ['18:00', 'Evening bulletin'], ['21:00', 'Night wrap-up']],
    Comedy: [['19:00', 'Evening comedy'], ['21:30', 'Late-night laughs']],
    Movies: [['14:00', 'Afternoon movie'], ['20:00', 'Prime-time movie']],
    Food: [['11:00', 'Lunch recipes'], ['17:00', 'Dinner ideas']],
    Music: [['08:00', 'Morning playlist'], ['19:00', 'Evening hits']],
    Education: [['09:00', 'Morning lesson'], ['17:00', 'Revision hour']],
    Sports: [['19:00', 'Evening highlights']],
    Drama: [['20:00', 'Prime-time drama']],
  }[category] || [['09:00', 'Morning picks'], ['19:00', 'Evening picks'], ['21:00', 'Prime time']];
  const sorted = [...shows].sort((a, b) => (b.durationSec || 0) - (a.durationSec || 0));
  return {
    category: category || 'General',
    suggestions: slots.map(([time, label], i) => ({
      time, label, showId: sorted[i % Math.max(1, sorted.length)]?.id || null,
      showTitle: sorted[i % Math.max(1, sorted.length)]?.title || null,
    })),
    note: 'Based on when viewers usually watch this category. Applying pins these shows at these times; 24/7 auto programming fills the rest.',
  };
}

function cleanupSuggestions(shows = []) {
  const byVideo = new Map(); const byTitle = new Map(); const out = [];
  for (const s of shows) {
    const vid = s.youtubeVideoId || s.youtube_video_id;
    if (vid) {
      if (byVideo.has(vid)) out.push({ showId: s.id, title: s.title, reason: 'Duplicate of another show (same video)', action: 'remove' });
      else byVideo.set(vid, s);
    }
    const key = String(s.title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (key && byTitle.has(key) && byVideo.get(vid)?.id === s.id) {
      out.push({ showId: s.id, title: s.title, reason: 'Same title as another show — possible duplicate', action: 'review' });
    } else if (key) byTitle.set(key, s);
    if ((s.durationSec ?? s.duration_sec) != null && (s.durationSec ?? s.duration_sec) < 60) {
      out.push({ showId: s.id, title: s.title, reason: 'Very short (under 1 minute) — may feel like a Short in the schedule', action: 'review' });
    }
    if (!s.posterUrl && !vid) {
      out.push({ showId: s.id, title: s.title, reason: 'No poster/thumbnail — guide will look plain', action: 'review' });
    }
  }
  return out;
}

function recommend({ channels = [], favourites = [], recent = [], watchedCategories = [], limit = 8 } = {}) {
  const favSet = new Set(favourites); const recentSet = new Set(recent);
  const catScore = {};
  for (const c of watchedCategories) catScore[c] = (catScore[c] || 0) + 2;
  for (const c of channels) if (favSet.has(c.id) && c.category) catScore[c.category] = (catScore[c.category] || 0) + 3;
  return channels.map((c) => {
    let score = 0; const why = [];
    if (favSet.has(c.id)) { score += 5; why.push('one of your favourites'); }
    if (recentSet.has(c.id)) { score += 3; why.push('you watched it recently'); }
    if (c.category && catScore[c.category]) { score += catScore[c.category]; why.push(`you like ${c.category}`); }
    if (c.featured) { score += 2; why.push('featured by SetupBox'); }
    if ((c.showCount ?? c.shows?.length ?? 0) >= 10) { score += 1; why.push('lots of shows'); }
    return { channel: c, score, why: why.length ? `Because ${why.join(' and ')}` : 'Popular on SetupBox' };
  }).sort((a, b) => b.score - a.score).slice(0, limit);
}

function smartSearch(query, { channels = [], shows = [] } = {}) {
  const topic = detectTopic(query);
  const words = new Set([...topic.keywords, ...(topic.language ? [topic.language] : [])]);
  const scoreText = (text, cat) => {
    const t = String(text || '').toLowerCase(); let s = 0;
    for (const w of words) if (t.includes(w)) s += 3;
    if (cat && topic.category !== 'General' && cat === topic.category) s += 4;
    if (topic.mood && t.includes(topic.mood)) s += 1;
    return s;
  };
  return {
    topic,
    channels: channels.map((c) => ({ channel: c, score: scoreText(`${c.name} ${c.description}`, c.category) }))
      .filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 12),
    shows: shows.map((s) => ({ show: s, score: scoreText(`${s.title} ${s.description}`, s.category) }))
      .filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 12),
  };
}

function analyticsInsights(stats = {}) {
  const lines = []; const suggestions = [];
  const users = stats.totalUsers ?? stats.users ?? 0;
  const active = stats.activeUsers7 ?? 0;
  const watchMin = Math.round((stats.watchSeconds7 ?? stats.watchSeconds ?? 0) / 60);
  if (users) lines.push(`${users} registered users, ${active} active in the last 7 days (${users ? Math.round((active / users) * 100) : 0}%).`);
  if (watchMin) lines.push(`Viewers watched about ${watchMin} minutes this week.`);
  if (stats.topChannel) lines.push(`Top channel: ${stats.topChannel}.`);
  if (stats.newUsers7 != null) lines.push(`${stats.newUsers7} new signups this week.`);
  if (users && active / users < 0.3) suggestions.push('Many users are inactive — try a homepage offer or announcement to bring them back.');
  if (!stats.topChannel) suggestions.push('Feature a strong channel on the homepage so new users find something instantly.');
  suggestions.push('Use AI Auto-fill to keep popular channels fresh without manual work.');
  if (stats.premiumUsers != null && users && stats.premiumUsers / users < 0.05) {
    suggestions.push('Premium uptake is low — a promo code offer on the homepage could help.');
  }
  return { summary: lines.join(' ') || 'Not enough activity yet for insights.', suggestions };
}

const HELP_TOPICS = [
  { keys: ['clock', 'face', 'attendance', 'haziri'], answer: 'Staff clock in with face scan: Admin → clock screen, register your face the first time, then clock in/out. Super admin can grant a bypass or turn the gate off in Global Settings. / Staff ko face scan se clock in karna hai; pehli baar face register karo.' },
  { keys: ['studio', 'uploader', 'upload', 'channel banana', 'create channel'], answer: 'Studio is for uploaders. Tap "Become an uploader" on Home/Profile, then Studio appears — create channels, add shows, or use AI to generate a whole channel from an idea.' },
  { keys: ['ai channel', 'auto channel', 'ai se'], answer: 'Studio → AI Channel: type an idea like "gujarati bhajan morning", preview the shows SetupBox AI finds, edit, then create. It sets up 24/7 programming and logo automatically.' },
  { keys: ['volume', 'awaaz', 'awaz', 'sound'], answer: 'Remote VOL +/− changes volume in exact 5% steps; the % shows on the remote and TV. Mute remembers your level; volume-up unmutes. Mobile TV volume is separate from TV volume.' },
  { keys: ['notification', 'bell', 'alert'], answer: 'Profile → Notifications: master ON/OFF for everything, per-type switches, and per-channel bells (also on Guide/Store). Master off stops all; channel off stops that channel.' },
  { keys: ['premium', 'promo', 'payment', 'stripe'], answer: 'Profile → Premium shows your plan, expiry and promo-code redeem. Payments need Stripe keys set by the admin on the server.' },
  { keys: ['remote', 'pair', 'tv connect'], answer: 'Open TV on the television, scan the QR or enter the pairing code in Remote on your phone. Multiple phones can control one TV.' },
  { keys: ['guide', 'catch', 'catchup', 'missed'], answer: 'Guide shows now/next for every channel. Programmes from the last 7 days can be watched from the start with Catch-up.' },
  { keys: ['slow', 'wake', 'loading', 'server'], answer: 'The free server sleeps after 15 idle minutes; the app wakes it automatically and keep-alive pings minimise this. First load after a long idle gap can still take up to a minute.' },
];
function helpAnswer(question, kbArticles = []) {
  const q = String(question || '').toLowerCase();
  const kb = (kbArticles || []).find((a) => {
    const text = `${a.title || ''} ${a.body || ''}`.toLowerCase();
    return q.split(/\s+/).filter((w) => w.length > 3).some((w) => text.includes(w));
  });
  if (kb) return { answer: clean(kb.body || kb.title, 600), source: `Knowledge base: ${kb.title}` };
  const hit = HELP_TOPICS.find((t) => t.keys.some((k) => q.includes(k)));
  if (hit) return { answer: hit.answer, source: 'SetupBox AI (built-in)' };
  return {
    answer: 'I can help with channels, Studio/uploader, AI auto-fill, volume, notifications, premium, pairing, guide/catch-up and staff clock-in. Try asking about one of those — Hinglish bhi chalega!',
    source: 'SetupBox AI (built-in)',
  };
}

/** Is an AI auto-fill rule due for a top-up run? */
function autofillDue(rule, now = new Date()) {
  if (!rule || rule.enabled === false) return false;
  if (!rule.frequency || rule.frequency === 'once') return false;
  const last = rule.lastRunAt ? new Date(rule.lastRunAt).getTime() : 0;
  const gap = rule.frequency === 'daily' ? 24 * 3600e3 : 7 * 24 * 3600e3;
  return now.getTime() - last >= gap;
}

module.exports = {
  VOLUME_STEP, normalizeVolume, normalizeVolumeState, applyVolumeCommand,
  NOTIF_TYPES, defaultNotificationPrefs, normalizeNotificationPrefs, shouldNotify,
  uploaderStatus, isUploader,
  LANGUAGES, detectTopic, expandQueries, generatedLogo, planChannel, rankShows,
  describeChannel, writeAnnouncement, scheduleOptimiser, cleanupSuggestions,
  recommend, smartSearch, analyticsInsights, helpAnswer, autofillDue,
  clampInt, clean, titleCase,
};
