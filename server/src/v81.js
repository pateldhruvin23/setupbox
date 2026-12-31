'use strict';
/**
 * v8.1 — channel logo overlay (TV bug/watermark) + global user-side
 * settings controlled from Admin. Pure logic, unit-tested, no DB/HTTP.
 *
 * Precedence everywhere: admin FORCE > user preference > admin DEFAULT.
 * (e.g. logo overlay force-off beats the channel toggle; a user's own
 * theme beats the admin default theme.)
 */

const clampNum = (v, min, max, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};
const cleanStr = (v, max = 300) => String(v ?? '').trim().slice(0, max);

/* ---------------- channel logo overlay ---------------- */
const OVERLAY_POSITIONS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const OVERLAY_ANIMATIONS = ['always', 'periodic', 'fade'];
const OVERLAY_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml', 'image/gif'];
const OVERLAY_VIDEO_MIMES = ['video/mp4', 'video/webm'];
const OVERLAY_MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2MB image / GIF
const OVERLAY_MAX_VIDEO_BYTES = 5 * 1024 * 1024; // 5MB short video
const OVERLAY_MAX_VIDEO_SEC = 15; // advise 5-10s, hard cap 15s

const defaultLogoOverlay = () => ({
  enabled: false,
  mediaUrl: '', // '' = use the channel logo
  mediaType: 'image', // image | gif | video
  position: 'top-right',
  sizePct: 6, // % of player width (v11.2 small top-right default)
  opacity: 0.9,
  marginPx: 24,
  animation: 'always', // always | periodic | fade
  showSec: 8, // periodic: visible this long…
  intervalSec: 60, // …every this many seconds
  pill: false, // soft background pill behind the logo
  durationSec: null, // client-reported video length
});

function overlayMediaKind(url) {
  const v = String(url || '').trim();
  if (!v) return null;
  const data = /^data:([\w.+-]+\/[\w.+-]+);base64,/i.exec(v);
  if (data) {
    const mime = data[1].toLowerCase();
    if (mime === 'image/gif') return 'gif';
    if (OVERLAY_IMAGE_MIMES.includes(mime)) return 'image';
    if (OVERLAY_VIDEO_MIMES.includes(mime)) return 'video';
    return 'unsupported';
  }
  if (/^https?:\/\//i.test(v)) {
    const path = v.split(/[?#]/)[0].toLowerCase();
    if (path.endsWith('.gif')) return 'gif';
    if (/\.(png|jpe?g|webp|svg)$/.test(path)) return 'image';
    if (/\.(mp4|webm|m4v)$/.test(path)) return 'video';
    return 'image'; // extension-less CDN image URL: assume image
  }
  return 'unsupported';
}

/**
 * Validate overlay media. Returns { mediaUrl, mediaType } or throws an
 * Error with .status/.code set by the caller-friendly shape below.
 */
function validateOverlayMedia(url) {
  const v = String(url ?? '').trim();
  if (!v) return { mediaUrl: '', mediaType: 'image' };
  const kind = overlayMediaKind(v);
  if (kind === 'unsupported' || !kind) {
    const e = new Error('Logo overlay must be a PNG, JPG, WebP, SVG or GIF image, or a short MP4/WebM video (URL or upload)');
    e.status = 400; throw e;
  }
  const data = /^data:[\w.+-]+\/[\w.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(v);
  if (data) {
    const bytes = Buffer.byteLength(data[1].replace(/\s/g, ''), 'base64');
    const max = kind === 'video' ? OVERLAY_MAX_VIDEO_BYTES : OVERLAY_MAX_IMAGE_BYTES;
    if (bytes > max) {
      const e = new Error(`Logo overlay ${kind} is too large (${(bytes / 1048576).toFixed(1)}MB) — max ${max / 1048576}MB`);
      e.status = 413; throw e;
    }
  } else if (v.length > 2048) {
    const e = new Error('Logo overlay URL is too long (max 2048 characters)');
    e.status = 400; throw e;
  }
  return { mediaUrl: v, mediaType: kind };
}

/** Merge + sanitise overlay settings (base = current channel settings). */
function normalizeLogoOverlay(input, base = defaultLogoOverlay()) {
  const src = (input && typeof input === 'object') ? input : {};
  const out = { ...defaultLogoOverlay(), ...(base || {}) };
  if (src.enabled !== undefined) out.enabled = !!src.enabled;
  const media = src.mediaUrl !== undefined ? src.mediaUrl
    : src.media_url !== undefined ? src.media_url : undefined;
  if (media !== undefined && media !== null) {
    const checked = validateOverlayMedia(media);
    out.mediaUrl = checked.mediaUrl;
    out.mediaType = checked.mediaType;
  }
  if (OVERLAY_POSITIONS.includes(src.position)) out.position = src.position;
  if (OVERLAY_ANIMATIONS.includes(src.animation)) out.animation = src.animation;
  out.sizePct = clampNum(src.sizePct ?? src.size_pct, 4, 40, out.sizePct);
  out.opacity = clampNum(src.opacity, 0.1, 1, out.opacity);
  out.marginPx = Math.round(clampNum(src.marginPx ?? src.margin_px, 0, 120, out.marginPx));
  out.showSec = Math.round(clampNum(src.showSec ?? src.show_sec, 2, 120, out.showSec));
  out.intervalSec = Math.round(clampNum(src.intervalSec ?? src.interval_sec, 10, 3600, out.intervalSec));
  if (src.pill !== undefined) out.pill = !!src.pill;
  const dur = src.durationSec ?? src.duration_sec;
  if (dur !== undefined) {
    out.durationSec = dur === null || dur === '' ? null
      : clampNum(dur, 0, OVERLAY_MAX_VIDEO_SEC, null);
    if (out.mediaType === 'video' && Number(dur) > OVERLAY_MAX_VIDEO_SEC) {
      const e = new Error(`Logo video is ${Math.round(Number(dur))}s — keep it 5–10 seconds (max ${OVERLAY_MAX_VIDEO_SEC}s)`);
      e.status = 400; throw e;
    }
  }
  return out;
}

const logoOverlayOf = (channel) => {
  let raw = channel?.logoOverlay ?? channel?.logo_overlay ?? null;
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = null; } }
  try { return normalizeLogoOverlay(raw || {}, defaultLogoOverlay()); }
  catch { return defaultLogoOverlay(); }
};

/**
 * Should the overlay show, and with what media?
 * globalMode: 'on' (channel decides) | 'force-on' | 'force-off'.
 */
function resolveLogoOverlay(channel, globalMode = 'on') {
  const settings = logoOverlayOf(channel);
  const mediaUrl = settings.mediaUrl || channel?.logoUrl || channel?.logo_url || '';
  const mediaType = settings.mediaUrl ? settings.mediaType : (overlayMediaKind(mediaUrl) || 'image');
  let visible = !!settings.enabled;
  if (globalMode === 'force-off') visible = false;
  if (globalMode === 'force-on') visible = true;
  if (!mediaUrl) visible = false;
  return { ...settings, mediaUrl, mediaType, visible, globalMode };
}

/* ---------------- global user-side settings ---------------- */
const LOGO_OVERLAY_MODES = ['on', 'force-on', 'force-off'];
const ACCENTS = ['violet', 'cyan', 'amber', 'emerald', 'rose'];
const QUALITIES = ['auto', '360', '480', '720', '1080'];
const GUIDE_DENSITIES = ['comfortable', 'compact'];

const defaultGlobalSettings = () => ({
  site: {
    name: 'Telnexa',
    logoUrl: '',
    supportEmail: '',
    footerText: '',
  },
  features: {
    // Mirrored into the existing feature flags (single enforcement path).
    registrations: true, store: true, autoSync: true, voice: true,
    catchup: true, push: true, guestMode: true, maintenance: false,
    share: true,
    logoOverlay: 'on', // on | force-on | force-off
  },
  defaults: {
    themeMode: 'dark', accent: 'violet', captions: false,
    quality: 'auto', dataSaver: false, notifications: true,
    guideDensity: 'comfortable',
  },
  limits: {
    maxChannelsPerUser: 0, // 0 = unlimited
    maxShowsPerChannel: 0,
    maxAutoSyncFollows: 0, // per user, across channels
    uploadSizeKb: 500,
  },
  home: {
    featuredRow: true, banners: true,
    continueWatching: true, recommendations: true,
    offers: true, // v9 homepage ads/offers/announcements section
  },
  // v9 staff clock-in gate + face verification (super admin exempt).
  staff: {
    clockInRequired: true, // employees must clock in before admin access
    faceClockRequired: true, // face scan required to clock in AND out
    faceThreshold: 0.5, // max descriptor distance counted as a match
  },
  // v9 premium plan (Stripe checkout when keys are set on the server).
  premium: {
    enabled: true,
    priceLabel: '£4.99/month',
    planDays: 30, // days granted per successful payment / grant default
    limitMultiplier: 5, // premium users get limits x this (0-limit stays unlimited)
    premiumOnlyChannels: true, // premium users may mark channels premium-only
  },
  maintenanceMessage: 'Telnexa is being looked after right now. Please try again soon.',
  // v10: Telnexa AI (built-in engine) + uploader approval.
  ai: {
    enabled: true, channelGenerator: true, autoFill: true,
    recommendations: true, smartSearch: true, writer: true,
    insights: true, helpAssistant: true, cleanup: true,
    whatToWatch: true, subtitles: true, channelHealth: true,
    bestTime: true, titleFixer: true, linkChecker: true,
    playlistChannels: true, staffScheduler: true,
    smartBrain: true, smartScoring: true, seriesOrder: true,
    logoMaker: true, nameWriter: true, autoRefresh: true, premiumBuilder: true,
  },
  uploader: {
    approvalRequired: false, // false = instant self-serve opt-in
  },
  // v10.9 cricket/takeover/trailer/ads/background/info.
  v109: {
    cricket: true, takeover: true, trailerMaker: true, ads: true,
    catchupPreviews: true, backgroundPlay: true, liveInfoBox: true,
    premiumAdFree: true, adApprovalRequired: false,
    adPer1000Gbp: 5, adPerDayGbp: 10, adFrequencyCapPerHour: 3,
    adSkipAfterSec: 5,
    // v11.4.4 SportScore free live scores (football/basketball/cricket/tennis).
    sportScoreEnabled: true,
    sportScoreSports: ['football', 'basketball', 'cricket', 'tennis'],
  },
  // v10.10 advanced remote access.
  v1010: {
    advancedRemote: true, deviceManager: true, remotePermissions: true,
    lockModes: true, multiTv: true, scenes: true, findRemote: true,
    touchpad: true, remoteHealth: true, remoteSecurity: true,
  },
  // v10.11 AI Employees.
  v1011: { aiEmployees: true, dailyBriefing: true, briefingHour: 9 },
  // v11.1 advance UX.
  v111: { commandPalette: true, myList: true, onboarding: true, offlineBanner: true, jumpBackIn: true, installPrompt: true },
  // v11.4.7 premium glass design; Admin can roll back to classic.
  ui: { design: 'glass' },
});

const boolOr = (v, fallback) => (v === undefined ? fallback : !!v);
const pickOr = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
const limitOr = (v, fallback) => {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(n, 100000);
};

function normalizeGlobalSettings(input, base = defaultGlobalSettings()) {
  const src = (input && typeof input === 'object') ? input : {};
  const b = { ...defaultGlobalSettings(), ...(base || {}) };
  const site = { ...b.site, ...(src.site || {}) };
  const features = { ...b.features, ...(src.features || {}) };
  const defaults = { ...b.defaults, ...(src.defaults || {}) };
  const limits = { ...b.limits, ...(src.limits || {}) };
  const home = { ...b.home, ...(src.home || {}) };
  const staff = { ...b.staff, ...(src.staff || {}) };
  const premium = { ...b.premium, ...(src.premium || {}) };
  const ai = { ...b.ai, ...(src.ai || {}) };
  const uploader = { ...b.uploader, ...(src.uploader || {}) };
  const v109 = { ...b.v109, ...(src.v109 || {}) };
  const v1010 = { ...b.v1010, ...(src.v1010 || {}) };
  const v1011 = { ...b.v1011, ...(src.v1011 || {}) };
  const v111 = { ...b.v111, ...(src.v111 || {}) };
  const ui = { ...(b.ui || {}), ...(src.ui || {}) };
  return {
    site: {
      // v10.8 rebrand: stored exact old default migrates; admin-customised names respected.
      name: (cleanStr(site.name, 60) === 'SetupBox' ? 'Telnexa' : cleanStr(site.name, 60)) || 'Telnexa',
      logoUrl: cleanStr(site.logoUrl, 2048),
      supportEmail: cleanStr(site.supportEmail, 120),
      footerText: cleanStr(site.footerText, 300),
    },
    features: {
      registrations: boolOr(features.registrations, true),
      store: boolOr(features.store, true),
      autoSync: boolOr(features.autoSync, true),
      voice: boolOr(features.voice, true),
      catchup: boolOr(features.catchup, true),
      push: boolOr(features.push, true),
      guestMode: boolOr(features.guestMode, true),
      maintenance: boolOr(features.maintenance, false),
      share: boolOr(features.share, true),
      logoOverlay: pickOr(features.logoOverlay, LOGO_OVERLAY_MODES, 'on'),
    },
    defaults: {
      themeMode: pickOr(defaults.themeMode, ['dark', 'light'], 'dark'),
      accent: pickOr(defaults.accent, ACCENTS, 'violet'),
      captions: boolOr(defaults.captions, false),
      quality: pickOr(defaults.quality, QUALITIES, 'auto'),
      dataSaver: boolOr(defaults.dataSaver, false),
      notifications: boolOr(defaults.notifications, true),
      guideDensity: pickOr(defaults.guideDensity, GUIDE_DENSITIES, 'comfortable'),
    },
    limits: {
      maxChannelsPerUser: limitOr(limits.maxChannelsPerUser, 0),
      maxShowsPerChannel: limitOr(limits.maxShowsPerChannel, 0),
      maxAutoSyncFollows: limitOr(limits.maxAutoSyncFollows, 0),
      uploadSizeKb: Math.min(5120, Math.max(50, limitOr(limits.uploadSizeKb, 500) || 500)),
    },
    home: {
      featuredRow: boolOr(home.featuredRow, true),
      banners: boolOr(home.banners, true),
      continueWatching: boolOr(home.continueWatching, true),
      recommendations: boolOr(home.recommendations, true),
      offers: boolOr(home.offers, true),
    },
    staff: {
      clockInRequired: boolOr(staff.clockInRequired, true),
      faceClockRequired: boolOr(staff.faceClockRequired, true),
      faceThreshold: clampNum(staff.faceThreshold, 0.3, 0.7, 0.5),
    },
    premium: {
      enabled: boolOr(premium.enabled, true),
      priceLabel: cleanStr(premium.priceLabel, 60) || '£4.99/month',
      planDays: Math.round(clampNum(premium.planDays, 1, 366, 30)),
      limitMultiplier: Math.round(clampNum(premium.limitMultiplier, 1, 100, 5)),
      premiumOnlyChannels: boolOr(premium.premiumOnlyChannels, true),
    },
    ai: {
      enabled: boolOr(ai.enabled, true),
      channelGenerator: boolOr(ai.channelGenerator, true),
      autoFill: boolOr(ai.autoFill, true),
      recommendations: boolOr(ai.recommendations, true),
      smartSearch: boolOr(ai.smartSearch, true),
      writer: boolOr(ai.writer, true),
      insights: boolOr(ai.insights, true),
      helpAssistant: boolOr(ai.helpAssistant, true),
      cleanup: boolOr(ai.cleanup, true),
      whatToWatch: boolOr(ai.whatToWatch, true),
      subtitles: boolOr(ai.subtitles, true),
      channelHealth: boolOr(ai.channelHealth, true),
      bestTime: boolOr(ai.bestTime, true),
      titleFixer: boolOr(ai.titleFixer, true),
      linkChecker: boolOr(ai.linkChecker, true),
      playlistChannels: boolOr(ai.playlistChannels, true),
      staffScheduler: boolOr(ai.staffScheduler, true),
      smartBrain: boolOr(ai.smartBrain, true),
      smartScoring: boolOr(ai.smartScoring, true),
      seriesOrder: boolOr(ai.seriesOrder, true),
      logoMaker: boolOr(ai.logoMaker, true),
      nameWriter: boolOr(ai.nameWriter, true),
      autoRefresh: boolOr(ai.autoRefresh, true),
      premiumBuilder: boolOr(ai.premiumBuilder, true),
    },
    uploader: {
      approvalRequired: boolOr(uploader.approvalRequired, false),
    },
    v109: {
      cricket: boolOr(v109.cricket, true), takeover: boolOr(v109.takeover, true),
      trailerMaker: boolOr(v109.trailerMaker, true), ads: boolOr(v109.ads, true),
      catchupPreviews: boolOr(v109.catchupPreviews, true),
      backgroundPlay: boolOr(v109.backgroundPlay, true),
      liveInfoBox: boolOr(v109.liveInfoBox, true),
      premiumAdFree: boolOr(v109.premiumAdFree, true),
      adApprovalRequired: boolOr(v109.adApprovalRequired, false),
      adPer1000Gbp: clampNum(v109.adPer1000Gbp, 0, 1000, 5),
      adPerDayGbp: clampNum(v109.adPerDayGbp, 0, 1000, 10),
      adFrequencyCapPerHour: Math.round(clampNum(v109.adFrequencyCapPerHour, 0, 60, 3)),
      adSkipAfterSec: Math.round(clampNum(v109.adSkipAfterSec, 0, 30, 5)),
      sportScoreEnabled: boolOr(v109.sportScoreEnabled, true),
      // v11.4.7: expand any saved subset (live had ["cricket"] only, so
      // football/tennis/basketball scores never showed) to all 4 sports.
      // Admin can re-restrict in Admin → Live Score after this deploy;
      // a restriction saved from now on is kept via sportScoreSportsV1147.
      sportScoreSports: (() => {
        const all = ['football', 'basketball', 'cricket', 'tennis'];
        if (v109.sportScoreSportsV1147 === true && Array.isArray(v109.sportScoreSports)) {
          return v109.sportScoreSports.filter((x, i, a) => all.includes(x) && a.indexOf(x) === i);
        }
        return all;
      })(),
      sportScoreSportsV1147: true,
    },
    v1010: {
      advancedRemote: boolOr(v1010.advancedRemote, true),
      deviceManager: boolOr(v1010.deviceManager, true),
      remotePermissions: boolOr(v1010.remotePermissions, true),
      lockModes: boolOr(v1010.lockModes, true),
      multiTv: boolOr(v1010.multiTv, true),
      scenes: boolOr(v1010.scenes, true),
      findRemote: boolOr(v1010.findRemote, true),
      touchpad: boolOr(v1010.touchpad, true),
      remoteHealth: boolOr(v1010.remoteHealth, true),
      remoteSecurity: boolOr(v1010.remoteSecurity, true),
    },
    v1011: {
      aiEmployees: boolOr(v1011.aiEmployees, true),
      dailyBriefing: boolOr(v1011.dailyBriefing, true),
      briefingHour: Math.round(clampNum(v1011.briefingHour, 0, 23, 9)),
    },
    v111: {
      commandPalette: boolOr(v111.commandPalette, true),
      myList: boolOr(v111.myList, true),
      onboarding: boolOr(v111.onboarding, true),
      offlineBanner: boolOr(v111.offlineBanner, true),
      jumpBackIn: boolOr(v111.jumpBackIn, true),
      installPrompt: boolOr(v111.installPrompt, true),
    },
    ui: { design: pickOr(ui.design, ['glass', 'classic'], 'glass') },
    maintenanceMessage: (() => { const m = cleanStr(
      src.maintenanceMessage !== undefined ? src.maintenanceMessage : b.maintenanceMessage, 500,
    ); return (!m || m === 'SetupBox is being looked after right now. Please try again soon.')
      ? defaultGlobalSettings().maintenanceMessage : m; })(),
  };
}

/** Everything here is safe to show any visitor (no secrets/limits detail beyond UX). */
const publicGlobalSettings = (settings) => normalizeGlobalSettings(settings);

/** Flags view of the settings, for the existing flag enforcement path. */
const flagsFromSettings = (settings) => {
  const f = normalizeGlobalSettings(settings).features;
  return {
    registrations: f.registrations, store: f.store, autoSync: f.autoSync,
    voice: f.voice, catchup: f.catchup, push: f.push,
    guestMode: f.guestMode, maintenance: f.maintenance, share: f.share,
  };
};

/**
 * Precedence helper: admin force > user pref > admin default.
 * forced: undefined/null = not forced.
 */
function resolvePreference({ forced, userValue, adminDefault }) {
  if (forced !== undefined && forced !== null) return forced;
  if (userValue !== undefined && userValue !== null) return userValue;
  return adminDefault;
}

/** Limit check: returns an error message string, or null when allowed. */
function limitError(kind, currentCount, limit) {
  if (!limit || limit <= 0) return null; // 0 = unlimited
  if (currentCount >= limit) {
    const labels = {
      channels: `channel limit reached (${limit} per user, set by the admin)`,
      shows: `show limit reached (${limit} per channel, set by the admin)`,
      follows: `auto-sync limit reached (${limit} followed channels per user, set by the admin)`,
    };
    return labels[kind] || `limit reached (${limit})`;
  }
  return null;
}

module.exports = {
  OVERLAY_POSITIONS, OVERLAY_ANIMATIONS, OVERLAY_MAX_IMAGE_BYTES,
  OVERLAY_MAX_VIDEO_BYTES, OVERLAY_MAX_VIDEO_SEC,
  defaultLogoOverlay, overlayMediaKind, validateOverlayMedia,
  normalizeLogoOverlay, logoOverlayOf, resolveLogoOverlay,
  LOGO_OVERLAY_MODES, ACCENTS, QUALITIES, GUIDE_DENSITIES,
  defaultGlobalSettings, normalizeGlobalSettings, publicGlobalSettings,
  flagsFromSettings, resolvePreference, limitError,
};
