'use strict';
/** v10.10 advanced remote access — pure logic (unit-tested). */

const LOCK_MODES = ['off', 'owner', 'kids', 'party', 'approve'];
const EXPIRY_PRESETS = ['1h', 'tonight', '7d', 'custom'];
const SCENE_PRESETS = [
  { key: 'movie-night', name: '🎬 Movie Night', volume: 70, quality: '1080', subtitleLang: 'en', category: 'Movies', lights: 'dim' },
  { key: 'kids-time', name: '🧒 Kids Time', volume: 40, quality: '720', subtitleLang: 'en', category: 'Kids', lights: 'bright' },
  { key: 'news-morning', name: '📰 News Morning', volume: 50, quality: '720', subtitleLang: 'en', category: 'News', lights: 'bright' },
];

const boolOr = (v, d) => (v === undefined ? d : !!v);
function normalizePerms(input, base) {
  const src = (input && typeof input === 'object') ? input : {};
  const b = base || {};
  return {
    channel: boolOr(src.channel, boolOr(b.channel, true)),
    volume: boolOr(src.volume, boolOr(b.volume, true)),
    guide: boolOr(src.guide, boolOr(b.guide, true)),
    playback: boolOr(src.playback, boolOr(b.playback, true)),
    premium: boolOr(src.premium, boolOr(b.premium, true)),
    kidsOnly: boolOr(src.kidsOnly, boolOr(b.kidsOnly, false)),
  };
}
const FULL_PERMS = normalizePerms({});
const PARTY_PERMS = normalizePerms({ channel: true, volume: true, guide: false, playback: false, premium: false });

function expiryForPreset(preset, now = new Date(), customHours) {
  const t = new Date(now).getTime();
  if (preset === '1h') return new Date(t + 3600000);
  if (preset === '7d') return new Date(t + 7 * 86400000);
  if (preset === 'tonight') {
    // End of today in Europe/London, computed via Intl parts + offset probe.
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London', hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(t));
    const get = (k) => Number(parts.find((p) => p.type === k)?.value || 0);
    const londonAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
    const offsetMs = londonAsUtc - t; // London clock minus UTC clock
    const endLondonAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), 23, 59, 59);
    let end = endLondonAsUtc - offsetMs;
    if (end <= t) end += 86400000;
    return new Date(end);
  }
  const hours = Math.max(1, Math.min(24 * 30, Number(customHours) || 6));
  return new Date(t + hours * 3600000);
}

function commandCategory(type) {
  const t = String(type || '');
  if (['volume', 'volumeUp', 'volumeDown', 'mute', 'unmute', 'toggleMute'].includes(t)) return 'volume';
  if (['showGuide', 'hideGuide'].includes(t)) return 'guide';
  if (['play', 'pause', 'togglePlay', 'restartShow', 'restart', 'restart_show', 'nextShow', 'previousShow'].includes(t)) return 'playback';
  if (['selectChannel', 'selectShow', 'selectChannelNumber', 'channelUp', 'channelDown', 'previousChannel'].includes(t)) return 'channel';
  if (['setQuality', 'quality', 'set_quality', 'changeQuality'].includes(t)) return 'playback';
  return 'other';
}

/** Returns null when allowed, else a human reason. channel may be null. */
function commandDenial(perms, cmd, channel) {
  const p = normalizePerms(perms);
  const cat = commandCategory(cmd?.type);
  if (cat === 'volume' && !p.volume) return 'Volume control is not allowed for this remote';
  if (cat === 'guide' && !p.guide) return 'Guide access is not allowed for this remote';
  if (cat === 'playback' && !p.playback) return 'Playback control is not allowed for this remote';
  if (cat === 'channel') {
    if (!p.channel) return 'Channel changing is not allowed for this remote';
    if (channel) {
      if (!p.premium && channel.premiumOnly) return 'Premium channels are not allowed for this remote';
      if (p.kidsOnly && String(channel.category || '').toLowerCase() !== 'kids') {
        return 'Kids-safe mode: only Kids channels are allowed for this remote';
      }
    }
  }
  return null;
}

/**
 * Lock-mode gate. Returns null when allowed, else reason.
 * owner/tvLocal always allowed (kids lock still lets owner through;
 * PIN unlock is for the TV screen / guest side).
 */
function lockDenial(mode, { isOwner = false, tvLocal = false, isGuest = false, approved = false, cmd } = {}) {
  const m = LOCK_MODES.includes(mode) ? mode : 'off';
  if (isOwner || tvLocal || m === 'off') return null;
  if (m === 'owner') return 'Remote is locked by the owner';
  if (m === 'kids') return 'Kids lock is on — the owner PIN is needed to control this TV';
  if (m === 'party') return commandDenial(PARTY_PERMS, cmd, null)
    ? 'Party mode: guests can change channel and volume only' : null;
  if (m === 'approve') return isGuest && !approved
    ? 'Approve mode: ask the owner to approve your request first'
    : null;
  return null;
}

function normalizeScene(input, base = {}) {
  const src = (input && typeof input === 'object') ? input : {};
  const clamp = (v, lo, hi, d) => {
    const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
  };
  return {
    name: String(src.name ?? base.name ?? 'My scene').trim().slice(0, 60) || 'My scene',
    emoji: String(src.emoji ?? base.emoji ?? '🎬').slice(0, 8),
    channelId: src.channelId !== undefined ? (src.channelId || null) : (base.channelId || null),
    category: String(src.category ?? base.category ?? '').trim().slice(0, 40),
    volume: clamp(src.volume ?? base.volume, 0, 100, 50),
    quality: ['auto', '360', '480', '720', '1080'].includes(String(src.quality ?? base.quality))
      ? String(src.quality ?? base.quality) : 'auto',
    subtitleLang: ['off', 'en', 'hi', 'gu'].includes(String(src.subtitleLang ?? base.subtitleLang))
      ? String(src.subtitleLang ?? base.subtitleLang) : 'en',
    lights: ['dim', 'bright', 'off', 'party'].includes(String(src.lights ?? base.lights))
      ? String(src.lights ?? base.lights) : 'dim', // placeholder for smart lights
    scheduleTime: /^\d{2}:\d{2}$/.test(String(src.scheduleTime ?? base.scheduleTime ?? ''))
      ? String(src.scheduleTime ?? base.scheduleTime) : '',
    scheduleDays: Array.isArray(src.scheduleDays ?? base.scheduleDays)
      ? [...new Set((src.scheduleDays ?? base.scheduleDays).map(Number).filter((d) => d >= 0 && d <= 6))]
      : [],
    enabled: boolOr(src.enabled, boolOr(base.enabled, true)),
  };
}

/** Commands a scene runs, in order (channel resolved by caller). */
function sceneCommands(scene, channelId) {
  const s = normalizeScene(scene);
  const cmds = [];
  if (channelId || s.channelId) cmds.push({ type: 'selectChannel', channelId: channelId || s.channelId });
  cmds.push({ type: 'volume', volume: s.volume });
  cmds.push({ type: 'setQuality', quality: s.quality });
  cmds.push({ type: 'play' });
  return cmds;
}

/** Is a scheduled scene due in this minute (London wall clock parts)? */
function sceneDue(scene, parts) {
  const s = normalizeScene(scene);
  if (!s.enabled || !s.scheduleTime) return false;
  const hhmm = `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
  if (hhmm !== s.scheduleTime) return false;
  if (s.scheduleDays.length && !s.scheduleDays.includes(parts.weekday)) return false;
  return true;
}

function healthQuality(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return { label: 'unknown', score: 0 };
  if (n < 80) return { label: 'excellent', score: 100 };
  if (n < 200) return { label: 'good', score: 80 };
  if (n < 500) return { label: 'fair', score: 55 };
  if (n < 1200) return { label: 'poor', score: 30 };
  return { label: 'very poor', score: 10 };
}

/** Sliding-window attempt limiter (pairing / guest claim). */
function createAttemptLimiter({ max = 5, windowMs = 10 * 60000 } = {}) {
  const hits = new Map();
  const prune = (key, now) => {
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length) hits.set(key, arr); else hits.delete(key);
    return arr;
  };
  return {
    /** Record a failure; returns {count, blocked, suspicious}. */
    fail(key, now = Date.now()) {
      const arr = prune(key, now); arr.push(now); hits.set(key, arr);
      return { count: arr.length, blocked: arr.length >= max, suspicious: arr.length === max };
    },
    blocked(key, now = Date.now()) { return prune(key, now).length >= max; },
    count(key, now = Date.now()) { return prune(key, now).length; },
    clear(key) { hits.delete(key); },
  };
}

const deviceNameGuess = (ua = '') => {
  const s = String(ua);
  if (/iPhone/i.test(s)) return 'iPhone';
  if (/iPad/i.test(s)) return 'iPad';
  if (/Android/i.test(s)) return 'Android phone';
  if (/Macintosh/i.test(s)) return 'Mac';
  if (/Windows/i.test(s)) return 'Windows PC';
  if (/CrOS/i.test(s)) return 'Chromebook';
  if (/Linux/i.test(s)) return 'Linux device';
  return 'Remote phone';
};

module.exports = {
  LOCK_MODES, EXPIRY_PRESETS, SCENE_PRESETS, FULL_PERMS, PARTY_PERMS,
  normalizePerms, expiryForPreset, commandCategory, commandDenial,
  lockDenial, normalizeScene, sceneCommands, sceneDue, healthQuality,
  createAttemptLimiter, deviceNameGuess,
};
