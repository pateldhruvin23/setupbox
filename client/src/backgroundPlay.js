/* Telnexa v11.3.1 — background / screen-off play visibility logic (pure).
   Premium keeps playing when the phone locks or the app is backgrounded
   (browser/PWA limits apply — iOS may stop YouTube embeds). Free pauses
   with an upsell. These helpers decide what the UI shows so the mobile
   player pill, Profile test panel and return toast always agree. */

export function isPremiumUser(u) {
  return !!(u?.isPremium || u?.premium?.active
    || (u?.premium?.until && new Date(u.premium.until) > new Date()));
}

export function isAdFreeUser(u) {
  return !!(u?.isAdFree || u?.adFree?.active
    || ((u?.adFreeUntil || u?.adFree?.until)
      && new Date(u.adFreeUntil || u.adFree.until) > new Date()));
}

/* Staff (owner/manager/employee) must never be blocked by their own
   Premium gate when testing — the Manager account is on the free plan. */
export function isStaffUser(u) {
  return !!(u && (u.isStaff || u.isManager || u.isSuperAdmin || u.isEmployee
    || u.staffPreset
    || ['super_admin', 'admin', 'employee', 'manager'].includes(u.role)));
}

/* THE one eligibility rule, used by player, panel and PiP alike:
   Premium OR ad-free active OR staff. Free normal users pause. */
export function backgroundPlayEligibility(user) {
  const premium = isPremiumUser(user);
  const adFree = isAdFreeUser(user);
  const staff = isStaffUser(user);
  const reason = premium ? 'premium' : adFree ? 'ad-free' : staff ? 'staff' : null;
  return { eligible: !!reason, reason, premium, adFree, staff };
}
export const isBackgroundPlayEligible = (u) => backgroundPlayEligibility(u).eligible;

/* Near-silent looping WAV (0.5s, 8kHz, all-silence samples). Played at
   volume 0.001 from the user's own play tap, it holds an iOS audio
   session so lock-screen controls appear and the session survives
   screen lock. It makes no audible sound. */
export const SILENT_AUDIO_DATA_URI = 'data:audio/wav;base64,UklGRsQPAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YaAPAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA';

/* state: 'on' (premium + enabled), 'off' (premium, turned off),
   'locked' (free — Premium feature), 'disabled' (admin turned it off). */
export function backgroundPlayState({ user, pref = 'on', adminEnabled = true } = {}) {
  const { eligible, reason, premium } = backgroundPlayEligibility(user);
  if (adminEnabled === false) {
    return { premium, eligible, reason, active: false, state: 'disabled', label: 'Background Play off', detail: 'Turned off by the admin for everyone.' };
  }
  if (!eligible) {
    return { premium, eligible, reason, active: false, state: 'locked', label: 'Background Play · Premium', detail: 'Free pauses when the screen locks. Premium (or ad-free) keeps playing.' };
  }
  if (pref === 'off') {
    return { premium, eligible, reason, active: false, state: 'off', label: 'Background Play OFF', detail: 'Turn it on in Profile → Background play.' };
  }
  const via = reason === 'staff' ? ' (staff)' : reason === 'ad-free' ? ' (ad-free)' : '';
  return { premium, eligible, reason, active: true, state: 'on', label: `Background Play ON${via}`, detail: 'Lock the screen or switch apps — playback keeps going and the lock screen shows the show title with play/pause.' };
}

export function formatBackgroundDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/* On returning to the app: only toast when playback really continued in
   the background (premium + enabled + was playing) for at least 5s. */
export function backgroundReturnToast({ hiddenAt, now = Date.now(), wasPlaying, premium, eligible, enabled } = {}) {
  if (!hiddenAt || !wasPlaying || !(eligible ?? premium) || !enabled) return null;
  const seconds = (now - hiddenAt) / 1000;
  if (seconds < 5) return null;
  return `Played in background ${formatBackgroundDuration(seconds)}`;
}

export function mediaSessionTitle({ showTitle, channelName } = {}) {
  const show = String(showTitle || '').trim();
  const channel = String(channelName || '').trim();
  if (show && channel && show !== channel) return { title: show, artist: channel, album: 'Telnexa' };
  return { title: show || channel || 'Telnexa', artist: channel && show ? channel : 'Telnexa', album: 'Telnexa' };
}

/* v11.3.1: what to do when the page hides/shows. Premium+enabled keeps
   playing (never pause); free pauses with the upsell; an ad on screen
   is never treated as background playback. On return, only auto-resume
   when it was playing and background play is allowed. */
export function visibilityAction({ hidden, playing, wasPlaying, premium, eligible, enabled, adActive } = {}) {
  if (adActive) return 'none';
  if (hidden) {
    if (!playing) return 'none';
    if (enabled) return 'keep';
    return (eligible ?? premium) ? 'pause' : 'pause-upsell';
  }
  return (wasPlaying && enabled) ? 'resume' : 'none';
}

/* Lock-screen progress: MediaSession.setPositionState throws on bad
   values (the old card sat at 0:00), so validate/clamp here. */
export function mediaSessionPosition({ duration, position, playbackRate } = {}) {
  const d = Number(duration); const pos = Number(position);
  if (!Number.isFinite(d) || d <= 0 || !Number.isFinite(pos)) return null;
  const rate = Number(playbackRate);
  return {
    duration: d,
    position: Math.min(d, Math.max(0, pos)),
    playbackRate: Number.isFinite(rate) && rate >= 0 ? rate : 1,
  };
}

/* Lock-screen seek. LIVE can never seek back; forward/to = live edge.
   Catch-up clamps inside the show. Returns null = ignore the seek. */
export function mediaSeekTarget({ action, position = 0, duration = 0, seekOffset = 10, seekTime, live, liveEdge } = {}) {
  if (live) {
    if (action === 'seekbackward') return null;
    return Number.isFinite(Number(liveEdge)) ? Math.max(0, Number(liveEdge)) : null;
  }
  const pos = Number(position) || 0;
  const off = Number(seekOffset) > 0 ? Number(seekOffset) : 10;
  let target;
  if (action === 'seekto') target = Number(seekTime);
  else if (action === 'seekbackward') target = pos - off;
  else if (action === 'seekforward') target = pos + off;
  else return null;
  if (!Number.isFinite(target)) return null;
  const d = Number(duration);
  return Math.min(Number.isFinite(d) && d > 0 ? d : target, Math.max(0, target));
}

/* iOS often refuses the first play() right after unlock/lock-screen
   tap, so resume retries a few times instead of giving up. */
export const RESUME_RETRY_DELAYS_MS = [0, 500, 1500, 3000, 6000];
export const HIDE_RETRY_DELAYS_MS = RESUME_RETRY_DELAYS_MS;

export function artworkList(artwork) {
  const src = String(artwork || '').trim() || '/icon-512.png';
  const type = /\.jpe?g($|\?)/i.test(src) ? 'image/jpeg'
    : /\.webp($|\?)/i.test(src) ? 'image/webp' : 'image/png';
  return ['96x96', '192x192', '512x512'].map((sizes) => ({ src, sizes, type }));
}

/* ===== v11.4.8 lock-screen accuracy + score badge + sound =====
   Dhruvin's iPhone screenshot: lock card showed pause icon + moving
   progress + ±10s seek, but no sound and no score. Causes: retries
   set playbackState='playing' optimistically while iOS had paused
   the YouTube iframe (only the silent keep-alive was "playing"),
   seek handlers were registered in LIVE mode, position state was
   throttled/stale, score metadata was skipped while a video played,
   and play() never un-muted / restored volume. Helpers below are
   pure so the exact behaviour is unit-tested. */

/* Which lock-screen buttons exist per mode. LIVE: no seek at all
   (iOS hides ±10s when no seek handler is registered); prev/next
   track = previous/next channel. Catch-up: seek stays. */
export function lockScreenHandlerPlan({ live } = {}) {
  return live
    ? { play: true, pause: true, stop: true, seekto: false, seekbackward: false, seekforward: false, previoustrack: true, nexttrack: true }
    : { play: true, pause: true, stop: true, seekto: true, seekbackward: true, seekforward: true, previoustrack: true, nexttrack: true };
}

/* Effective sound: never land at volume 0 unless the user muted.
   A stored volume of 0 with muted=false (sleep-timer fade, gesture
   swipe, sync drift) restores prevVolume, else 80. */
export function effectiveSound({ volume, muted, prevVolume } = {}) {
  const v = Math.round(Number(volume));
  const prev = Math.round(Number(prevVolume));
  if (muted) return { volume: Number.isFinite(v) && v > 0 ? Math.min(100, v) : (Number.isFinite(prev) && prev > 0 ? Math.min(100, prev) : 80), muted: true, restored: false };
  if (!Number.isFinite(v) || v <= 0) {
    return { volume: Number.isFinite(prev) && prev > 0 ? Math.min(100, prev) : 80, muted: false, restored: true };
  }
  return { volume: Math.min(100, v), muted: false, restored: false };
}

/* Restore sound then play, in that exact order, on whichever player
   exists. Returns the action log (tests assert unmute BEFORE play).
   User-muted is respected: mute() then play, never forced audible. */
export function restoreSoundAndPlay({ yt, video, volume, muted, prevVolume } = {}) {
  const sound = effectiveSound({ volume, muted, prevVolume });
  const actions = [];
  try {
    if (yt?.playVideo) {
      if (sound.muted) { yt.mute?.(); actions.push('yt.mute'); }
      else { yt.unMute?.(); actions.push('yt.unMute'); }
      yt.setVolume?.(sound.volume); actions.push(`yt.setVolume:${sound.volume}`);
      yt.playVideo(); actions.push('yt.playVideo');
    }
  } catch { /* player not ready; retry loop calls again */ }
  try {
    if (video) {
      video.muted = sound.muted; actions.push(`video.muted:${sound.muted}`);
      video.volume = sound.volume / 100; actions.push(`video.volume:${sound.volume}`);
      const r = video.play?.(); if (r?.catch) r.catch(() => {});
      actions.push('video.play');
    }
  } catch { /* ignore */ }
  return { sound, actions };
}

/* Honest position state: LIVE = offset/total of the current
   programme; catch-up = real player position/duration. Paused =>
   playbackRate 0 so iOS does not extrapolate a moving progress bar
   over a paused (silent) player. Always clamped/finite. */
export function lockScreenPosition({ live, liveElapsed, liveTotal, position, duration, playbackRate, playing } = {}) {
  const pos = live ? liveElapsed : position;
  const dur = live ? liveTotal : duration;
  const base = mediaSessionPosition({ duration: dur, position: pos, playbackRate });
  if (!base) return null;
  return { ...base, playbackRate: playing ? base.playbackRate : 0 };
}

const trunc = (s, n) => { const t = String(s || '').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/* Compact score for the lock-screen artist line / artwork badge. */
export function scoreBadgeText(match, maxLen = 64) {
  if (!match || match.status !== 'live') return '';
  const icon = match.icon || '🏆';
  let text = `${icon} ${match.teamA} ${match.scoreA || '—'} vs ${match.teamB} ${match.scoreB || '—'}`;
  if (text.length > maxLen) {
    text = `${icon} ${trunc(match.teamA, 16)} ${match.scoreA || '—'} vs ${trunc(match.teamB, 16)} ${match.scoreB || '—'}`;
  }
  return trunc(text, maxLen);
}

/* Metadata while a video plays AND a live match exists: title stays
   the show; artist carries channel + score. No match => clean. */
export function metadataWithScore({ showTitle, channelName, match } = {}) {
  const meta = mediaSessionTitle({ showTitle, channelName });
  const score = scoreBadgeText(match);
  if (!score) return { ...meta, score: '' };
  return { ...meta, artist: `${meta.artist} • ${score}`, score };
}

/* Draw the score badge strip on a canvas context (bottom bar).
   Pure drawing calls so tests can mock ctx and assert the text. */
export function drawScoreBadge(ctx, width, height, text) {
  if (!ctx || !text) return false;
  const barH = Math.max(44, Math.round(height * 0.16));
  ctx.fillStyle = 'rgba(4,32,38,0.92)';
  ctx.fillRect(0, height - barH, width, barH);
  ctx.fillStyle = '#22d3ee';
  ctx.fillRect(0, height - barH, width, 4);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let size = Math.round(barH * 0.42);
  ctx.font = `700 ${size}px system-ui, sans-serif`;
  while (size > 14 && ctx.measureText && ctx.measureText(text).width > width - 32) {
    size -= 2; ctx.font = `700 ${size}px system-ui, sans-serif`;
  }
  ctx.fillText(text, width / 2, height - barH / 2 + 2, width - 24);
  return true;
}

/* Artwork = show thumbnail with score badge strip, as a data URL.
   Any failure (CORS-tainted canvas, image load error, no canvas)
   returns null and the caller falls back to the plain thumbnail.
   Injectable doc/ImageCtor for tests. */
export async function generateScoreArtwork({ src, text, doc, ImageCtor, size = 512 } = {}) {
  if (!text) return null;
  try {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    const Img = ImageCtor || (typeof Image !== 'undefined' ? Image : null);
    if (!d?.createElement || !Img) return null;
    const canvas = d.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    // Branded backdrop first, so even a failed thumbnail still badges.
    ctx.fillStyle = '#04262e'; ctx.fillRect(0, 0, size, size);
    if (src) {
      const img = await new Promise((resolve) => {
        const i = new Img();
        try { i.crossOrigin = 'anonymous'; } catch { /* mock */ }
        i.onload = () => resolve(i);
        i.onerror = () => resolve(null);
        i.src = src;
      });
      if (img) {
        const iw = img.naturalWidth || img.width || size;
        const ih = img.naturalHeight || img.height || size;
        const scale = Math.max(size / iw, size / ih);
        const w = iw * scale; const h = ih * scale;
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
      }
    }
    if (!drawScoreBadge(ctx, size, size, text)) return null;
    return canvas.toDataURL('image/png');
  } catch { return null; }
}

/* Diagnostic snapshot for the Background Play panel, so the next
   screenshot/report says exactly what state the session was in. */
export function backgroundDiagSnapshot({ eligibility, keepAlive, playerState, muted, volume, live, score, playing, at } = {}) {
  return {
    at: at || new Date().toISOString(),
    eligible: !!eligibility?.eligible,
    reason: eligibility?.reason || null,
    keepAlive: keepAlive || 'unknown',
    playerState: playerState || 'unknown',
    playing: !!playing,
    muted: !!muted,
    volume: Number.isFinite(Number(volume)) ? Number(volume) : null,
    mode: live ? 'live' : 'catchup',
    score: score || '',
  };
}
