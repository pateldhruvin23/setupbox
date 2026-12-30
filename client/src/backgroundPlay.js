/* Telnexa v11.3.1 — background / screen-off play visibility logic (pure).
   Premium keeps playing when the phone locks or the app is backgrounded
   (browser/PWA limits apply — iOS may stop YouTube embeds). Free pauses
   with an upsell. These helpers decide what the UI shows so the mobile
   player pill, Profile test panel and return toast always agree. */

export function isPremiumUser(u) {
  return !!(u?.isPremium || u?.premium?.active
    || (u?.premium?.until && new Date(u.premium.until) > new Date()));
}

/* state: 'on' (premium + enabled), 'off' (premium, turned off),
   'locked' (free — Premium feature), 'disabled' (admin turned it off). */
export function backgroundPlayState({ user, pref = 'on', adminEnabled = true } = {}) {
  const premium = isPremiumUser(user);
  if (adminEnabled === false) {
    return { premium, active: false, state: 'disabled', label: 'Background Play off', detail: 'Turned off by the admin for everyone.' };
  }
  if (!premium) {
    return { premium, active: false, state: 'locked', label: 'Background Play · Premium', detail: 'Free pauses when the screen locks. Premium keeps playing.' };
  }
  if (pref === 'off') {
    return { premium, active: false, state: 'off', label: 'Background Play OFF', detail: 'Turn it on in Profile → Background play.' };
  }
  return { premium, active: true, state: 'on', label: 'Background Play ON', detail: 'Lock the screen or switch apps — playback keeps going and the lock screen shows the show title.' };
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
export function backgroundReturnToast({ hiddenAt, now = Date.now(), wasPlaying, premium, enabled } = {}) {
  if (!hiddenAt || !wasPlaying || !premium || !enabled) return null;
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
export function visibilityAction({ hidden, playing, wasPlaying, premium, enabled, adActive } = {}) {
  if (adActive) return 'none';
  if (hidden) {
    if (!playing) return 'none';
    if (enabled) return 'keep';
    return premium ? 'pause' : 'pause-upsell';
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
    playbackRate: Number.isFinite(rate) && rate > 0 ? rate : 1,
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
export const RESUME_RETRY_DELAYS_MS = [0, 350, 1000, 2200];

export function artworkList(artwork) {
  const src = String(artwork || '').trim() || '/icon-512.png';
  const type = /\.jpe?g($|\?)/i.test(src) ? 'image/jpeg'
    : /\.webp($|\?)/i.test(src) ? 'image/webp' : 'image/png';
  return ['96x96', '192x192', '512x512'].map((sizes) => ({ src, sizes, type }));
}
