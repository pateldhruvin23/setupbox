import { useEffect, useRef, useState } from 'react';
import { api, API_BASE, getToken } from './api.js';

/* ======================================================================
   SetupBox v6 shared client helpers:
   captions preference (OFF by default), analytics events + heartbeat,
   Web Push plumbing, and channel share URLs.
   ====================================================================== */

/* ---------------- Captions (off unless the user turns them on) ------ */
const CAPTIONS_KEY = 'stb_captions_enabled';

export function getCaptionsPref(user) {
  if (user && typeof user.captionsEnabled === 'boolean') return user.captionsEnabled;
  if (user && typeof user.captions_enabled === 'boolean') return user.captions_enabled;
  try { return localStorage.getItem(CAPTIONS_KEY) === '1'; } catch { return false; }
}

/** Persist locally (instant, works logged-out / on a TV) and, when
    signed in, on the account so every screen follows the same choice. */
export function setCaptionsPref(enabled, { sync = true } = {}) {
  const value = !!enabled;
  try { localStorage.setItem(CAPTIONS_KEY, value ? '1' : '0'); } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent('stb-captions', { detail: value }));
  if (sync && getToken()) {
    api('/api/profile', { method: 'PATCH', body: { captionsEnabled: value } })
      .catch(() => { /* local pref already saved; account sync is best-effort */ });
  }
  return value;
}

/** Reactive captions preference. Account value wins over the device. */
export function useCaptions(user) {
  const [enabled, setEnabled] = useState(() => getCaptionsPref(user));
  useEffect(() => {
    if (user && typeof (user.captionsEnabled ?? user.captions_enabled) === 'boolean') {
      const value = !!(user.captionsEnabled ?? user.captions_enabled);
      setEnabled(value);
      try { localStorage.setItem(CAPTIONS_KEY, value ? '1' : '0'); } catch { /* ignore */ }
    }
  }, [user?.id, user?.captionsEnabled, user?.captions_enabled]); // eslint-disable-line
  useEffect(() => {
    const on = (e) => setEnabled(!!e.detail);
    window.addEventListener('stb-captions', on);
    return () => window.removeEventListener('stb-captions', on);
  }, []);
  return [enabled, (v) => setEnabled(setCaptionsPref(v))];
}

/** Force YouTube captions off (or restore the module when opted in).
    cc_load_policy:0 stops auto-loading; unloading the module also kills
    captions the viewer had on in their YouTube account. Safe to call
    repeatedly — players call it on ready, on state change and whenever
    the video changes, because YouTube can re-add the track per video. */
export function applyCaptionsToYouTube(player, enabled) {
  if (!player) return;
  try {
    if (enabled) {
      player.loadModule?.('captions');
      player.loadModule?.('cc');
    } else {
      player.unloadModule?.('captions');
      player.unloadModule?.('cc');
      player.setOption?.('captions', 'track', {});
      player.setOption?.('cc', 'track', {});
    }
  } catch { /* module API is best-effort on some embeds */ }
}

/** Same, with a couple of retries: the captions module sometimes loads
    a beat after PLAYING starts. */
export function applyCaptionsSoon(player, enabled) {
  applyCaptionsToYouTube(player, enabled);
  if (enabled) return;
  [400, 1400].forEach((ms) => setTimeout(() => applyCaptionsToYouTube(player, false), ms));
}

/** HTML5 <video>: disable every text track unless captions are on. */
export function applyCaptionsToVideo(video, enabled) {
  if (!video?.textTracks) return;
  try {
    for (let i = 0; i < video.textTracks.length; i += 1) {
      const track = video.textTracks[i];
      if (track.kind === 'captions' || track.kind === 'subtitles') {
        track.mode = enabled ? 'showing' : 'disabled';
      }
    }
  } catch { /* ignore */ }
}

/* ---------------- Analytics ----------------------------------------- */
const lastSent = new Map();
const THROTTLE_MS = { heartbeat: 25000, play: 8000, channel_view: 8000, share: 3000, store_add: 3000 };

/** Fire-and-forget analytics event. Throttled per type+channel+show so
    re-renders / double taps never double-count. Never throws. */
export function trackEvent(type, { channelId, showId, seconds } = {}) {
  if (!type) return;
  const key = `${type}|${channelId || ''}|${showId || ''}`;
  const now = Date.now();
  const wait = THROTTLE_MS[type] ?? 5000;
  if (now - (lastSent.get(key) || 0) < wait) return;
  lastSent.set(key, now);
  const body = { type };
  if (channelId) body.channelId = channelId;
  if (showId) body.showId = showId;
  if (seconds != null) body.seconds = seconds;
  api('/api/analytics/events', { method: 'POST', body }).catch(() => {});
}

/** Play-start + 30s heartbeat for a player. Visibility-aware: a hidden
    tab / locked phone does not accrue watch time. */
export function usePlaybackAnalytics({ channelId, showId, playing }) {
  const playedRef = useRef('');
  useEffect(() => {
    if (!playing || !showId) return;
    const key = `${channelId || ''}|${showId}`;
    if (playedRef.current !== key) {
      playedRef.current = key;
      trackEvent('play', { channelId, showId });
    }
  }, [playing, channelId, showId]);
  useEffect(() => {
    if (!playing || !showId) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      trackEvent('heartbeat', { channelId, showId, seconds: 30 });
    }, 30000);
    return () => clearInterval(timer);
  }, [playing, channelId, showId]);
}

/* ---------------- Share URLs ---------------------------------------- */
export const shareCodeOf = (channel) =>
  channel?.shareCode || channel?.share_code || channel?.code || '';

/** Human share link: the backend serves an OG-preview page there and
    redirects people into the app page (/c/:code). */
export function shareUrlFor(channelOrCode) {
  const code = typeof channelOrCode === 'string' ? channelOrCode : shareCodeOf(channelOrCode);
  if (!code) return '';
  const base = API_BASE || window.location.origin;
  return `${base}/api/share/${encodeURIComponent(code)}`;
}
export const appShareUrlFor = (channelOrCode) => {
  const code = typeof channelOrCode === 'string' ? channelOrCode : shareCodeOf(channelOrCode);
  return code ? `${window.location.origin}/c/${encodeURIComponent(code)}` : '';
};

/* ---------------- Web Push ------------------------------------------ */
export function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

export const isIosDevice = () =>
  /iphone|ipad|ipod/i.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandaloneApp = () =>
  window.matchMedia?.('(display-mode: standalone)').matches
  || window.matchMedia?.('(display-mode: fullscreen)').matches
  || navigator.standalone === true;
export const pushSupported = () =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function pushRegistration() {
  // Register explicitly so push also works if the app-shell SW
  // registration in main.jsx has not run yet (e.g. first visit).
  const reg = await navigator.serviceWorker.register('/sw.js');
  return navigator.serviceWorker.ready.then(() => reg);
}

export async function getPushState() {
  const state = {
    supported: pushSupported(),
    iosNeedsInstall: isIosDevice() && !isStandaloneApp(),
    permission: 'Notification' in window ? Notification.permission : 'unsupported',
    configured: null, // null = not checked yet
    subscribed: false,
    endpoint: '',
  };
  try {
    const cfg = await api('/api/push/config');
    state.configured = !!cfg.configured;
    state.publicKey = cfg.publicKey || '';
  } catch { state.configured = false; }
  if (state.supported) {
    try {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js')
        || await navigator.serviceWorker.ready.catch(() => null);
      const sub = await reg?.pushManager?.getSubscription();
      state.subscribed = !!sub;
      state.endpoint = sub?.endpoint || '';
    } catch { /* not subscribed */ }
  }
  return state;
}

export async function enablePush() {
  if (!pushSupported()) throw new Error('Push notifications are not supported in this browser.');
  const cfg = await api('/api/push/config');
  if (!cfg.configured || !cfg.publicKey) {
    throw new Error('Push notifications are not configured on the server yet.');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Notifications are blocked — allow them in your browser settings, then try again.');
  }
  const reg = await pushRegistration();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(cfg.publicKey),
    });
  }
  await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
  return sub;
}

export async function disablePush() {
  if (!pushSupported()) return;
  const reg = await navigator.serviceWorker.getRegistration('/sw.js').catch(() => null)
    || await navigator.serviceWorker.ready.catch(() => null);
  const sub = await reg?.pushManager?.getSubscription().catch(() => null);
  if (sub) {
    await api('/api/push/subscribe', { method: 'DELETE', body: { endpoint: sub.endpoint } })
      .catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
}

/* ---------------- Formatting ---------------------------------------- */
export function fmtWatchTime(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}
export const fmtNum = (n) => (Number(n) || 0).toLocaleString('en-GB');
