/**
 * Mobile extras preferences, stored on this device (localStorage):
 * favourite channels, recent channels, continue-watching progress,
 * data-saver. Per-device by design — no account sync, works offline,
 * and never touches the paired TV's playback state.
 */
const KEY = 'stb_mobile_prefs_v1';
const MINI_KEY = 'stb_mini_player_v1';

const defaults = () => ({
  favourites: [], // channel ids
  recentChannels: [], // channel ids, newest first
  continueWatching: [], // {channelId, showId, title, channelName, poster, pos, dur, updatedAt}
  dataSaver: false,
  myList: [], // v11.1 saved channels {id,name,channelNumber,logoUrl,category}
});

export function loadPrefs() {
  try {
    return { ...defaults(), ...(JSON.parse(localStorage.getItem(KEY) || '{}')) };
  } catch {
    return defaults();
  }
}
export function savePrefs(patch) {
  const next = { ...loadPrefs(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent('stb-mobile-prefs', { detail: next }));
  return next;
}
export function usePrefsVersion() {
  // Tiny hook-free helper: components listen for the event themselves.
  return loadPrefs();
}
export const isFavourite = (channelId) => loadPrefs().favourites.includes(channelId);
export function toggleFavourite(channelId) {
  const prefs = loadPrefs();
  const favourites = prefs.favourites.includes(channelId)
    ? prefs.favourites.filter((id) => id !== channelId)
    : [channelId, ...prefs.favourites].slice(0, 30);
  return savePrefs({ favourites });
}
export function pushRecentChannel(channelId) {
  if (!channelId) return loadPrefs();
  const prefs = loadPrefs();
  const recentChannels = [channelId, ...prefs.recentChannels.filter((id) => id !== channelId)].slice(0, 10);
  return savePrefs({ recentChannels });
}
/** Save resume progress; finished / barely-started shows drop off. */
export function saveProgress(entry) {
  if (!entry?.showId || !entry?.channelId) return loadPrefs();
  const prefs = loadPrefs();
  const rest = prefs.continueWatching.filter((x) => x.showId !== entry.showId);
  const pos = Number(entry.pos) || 0;
  const dur = Number(entry.dur) || 0;
  const keep = pos >= 20 && (!dur || pos < dur - 30);
  const continueWatching = (keep
    ? [{ ...entry, pos, dur, updatedAt: Date.now() }, ...rest]
    : rest).slice(0, 12);
  return savePrefs({ continueWatching });
}
export const progressFor = (showId) =>
  loadPrefs().continueWatching.find((x) => x.showId === showId) || null;
export function removeProgress(showId) {
  const prefs = loadPrefs();
  return savePrefs({ continueWatching: prefs.continueWatching.filter((x) => x.showId !== showId) });
}

/** Haptic tap where supported (Android Chrome; iOS Safari has no vibrate). */
export function haptic(ms = 12) {
  try { navigator.vibrate?.(ms); } catch { /* ignore */ }
}

/**
 * Default quality from the connection: data-saver / save-data / slow
 * networks cap at 360-480p, fast connections get Auto (YouTube/HLS adapt).
 */
export function defaultQuality() {
  const prefs = loadPrefs();
  const conn = navigator.connection || {};
  if (prefs.dataSaver || conn.saveData) return '480';
  const type = conn.effectiveType || '';
  if (type === 'slow-2g' || type === '2g') return '360';
  if (type === '3g') return '480';
  if (conn.downlink && conn.downlink < 1.5) return '480';
  return 'auto';
}
export const qualityCap = () => (loadPrefs().dataSaver ? '480' : null);
const QUALITY_RANK = { 360: 1, 480: 2, 720: 3, 1080: 4, auto: 5 };
export function capQuality(q) {
  const cap = qualityCap();
  if (!cap) return q;
  return QUALITY_RANK[q] > QUALITY_RANK[cap] ? cap : q;
}

/* Mini-player hand-off between the mobile TV page and the floating
   mini player shown while browsing the rest of the app. */
export function setMiniPlayer(state) {
  try {
    if (state) sessionStorage.setItem(MINI_KEY, JSON.stringify(state));
    else sessionStorage.removeItem(MINI_KEY);
  } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent('stb-mini-player', { detail: state }));
}
export function getMiniPlayer() {
  try { return JSON.parse(sessionStorage.getItem(MINI_KEY) || 'null'); } catch { return null; }
}

/** v11.1 My List — save a channel for later (per-device, offline-safe). */
export function toggleMyList(channel) {
  if (!channel?.id) return loadPrefs();
  const prefs = loadPrefs();
  const exists = (prefs.myList || []).some((x) => x.id === channel.id);
  const myList = exists
    ? prefs.myList.filter((x) => x.id !== channel.id)
    : [{ id: channel.id, name: channel.name || 'Channel', channelNumber: channel.channelNumber ?? null,
         logoUrl: channel.logoUrl || '', category: channel.category || '' },
       ...(prefs.myList || [])].slice(0, 40);
  return savePrefs({ myList });
}
export function removeMyList(channelId) {
  const prefs = loadPrefs();
  return savePrefs({ myList: (prefs.myList || []).filter((x) => x.id !== channelId) });
}
export const inMyList = (channelId) => (loadPrefs().myList || []).some((x) => x.id === channelId);
