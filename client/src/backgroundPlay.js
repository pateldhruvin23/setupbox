/* Telnexa v11 — background / screen-off play visibility logic (pure).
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
