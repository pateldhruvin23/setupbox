import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { confirmDialog, promptDialog } from './confirmDialog.jsx';
import { Link, NavLink, Route, Routes, useLocation, useNavigate, useSearchParams, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { api, getGuestToken, getSocket, getToken, resetSocket, setGuestToken, setToken } from './api.js';
import MobileTv from './MobileTv.jsx';
import {
  broadcastProgrammeOf, broadcastModeOf, broadcastStartSec,
  expectedLivePosSec, liveOffsetSec, programmeDurationSec,
  driftAction, serverSkewMs, MODE_LIVE,
} from './livePlayback.js';
import GuidePage from './Guide.jsx';
import LegalPage from './Legal.jsx';
import { VoiceAssistantPanel, VoiceAssistantFab } from './VoiceAssistant.jsx';
import MiniPlayer from './MiniPlayer.jsx';
import ShareMenu from './ShareMenu.jsx';
import SharePage from './SharePage.jsx';
import LogoOverlay from './LogoOverlay.jsx';
import StudioLogoOverlay from './StudioLogoOverlay.jsx';
import StudioToolsV112 from './V112.jsx';
import { useGlobalConfig, useGlobalSettings } from './globalConfig.js';
const AdminPanel = lazy(() => import('./AdminPanel.jsx'));
const ChannelStats = lazy(() => import('./AdminPanel.jsx').then((m) => ({ default: m.ChannelStats })));
import { NotificationSettings, PushPromptBanner } from './Notifications.jsx';
import { HomeOffers, PremiumPanel } from './Premium.jsx';
import {
  BecomeUploader, AiChannelGenerator, AiAutoFillPanel, AiStudioTools, AiSmartPanel,
  AiHome, AiHelp, ChannelBell,
} from './AiV10.jsx';
import {
  WhatToWatchChat, WhatToWatchFab, StudioAi101, PlaylistToChannels,
  SubtitleLangPicker,
} from './AiV101.jsx';
import { applyVolumeCommand, normalizeVolumeState, volumeLabel } from './volume.js';
import { compressImageFile } from './upload.js';
import { API_BASE } from './api.js';
import { warmUpServer } from './api.js';
import {
  useCaptions, applyCaptionsSoon, applyCaptionsToVideo,
  trackEvent, usePlaybackAnalytics,
} from './v6.js';
import {
  loadPrefs, toggleFavourite, removeProgress, haptic,
} from './mobilePrefs.js';
import { CricketCard, LiveScoreStrip, TakeoverOverlay, TakeoverStudio, TrailerMaker, AdvertisePage, CricketAdmin, AdsAdmin, AdPlayer, isPremiumUser, adsOffUser, BackgroundPlayPanel } from './V109.jsx';
import { AdvancedRemote } from './RemoteV1010.jsx';
import { AccessibilityPanel, EmptyState, HomeLiveRows, PageSkeleton, PullRefresh, SearchPage, StudioTabs, applyAccessibility } from './UiV106.jsx';
import V111 from './V111.jsx';
import { PinGate, PinSettings, RemindersPage, cleanBrand } from './V113.jsx';
import { GoogleButton, TurnstileWidget, TwoFactorSection } from './V1146.jsx';
import { createUploader, fmtSize } from './videoUpload.js';
import { VersionsPage } from './Versions.jsx';
import { VerifyPage } from './Finance.jsx';

/* ------------------------------------------------------------------ */
/* Small inline SVG icons (no icon library, no emoji UI)               */
/* ------------------------------------------------------------------ */
const Icon = ({ d, size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d.split('|').map((p, i) => <path key={i} d={p} />)}
  </svg>
);
const I = {
  tv: 'M3 5h18v12H3z|M9 21h6',
  remote: 'M9 2.5h6a2.5 2.5 0 0 1 2.5 2.5v14a2.5 2.5 0 0 1-2.5 2.5H9A2.5 2.5 0 0 1 6.5 19V5A2.5 2.5 0 0 1 9 2.5z|M12 6h.01|M9.5 9.5h.01|M14.5 9.5h.01|M12 12.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z|M9.5 19h5',
  sliders: 'M4 7h10|M18 7h2|M4 17h4|M12 17h8|M14 4v6|M8 14v6',
  play: 'M7 4l13 8-13 8z',
  pause: 'M7 4h4v16H7z|M13 4h4v16h-4z',
  power: 'M12 3v8|M6.3 6.5a8 8 0 1 0 11.4 0',
  vol: 'M4 9v6h4l5 4V5L8 9H4z|M16 9a4 4 0 0 1 0 6|M18.5 6.5a8 8 0 0 1 0 11',
  mute: 'M4 9v6h4l5 4V5L8 9H4z|M16 9l6 6|M22 9l-6 6',
  back: 'M9 14L4 9l5-5|M4 9h10a6 6 0 0 1 0 12h-3',
  guide: 'M4 5h16v14H4z|M4 10h16|M9 10v9',
  home: 'M3 11l9-8 9 8|M5 10v10h14V10',
  chevU: 'M5 15l7-7 7 7',
  chevD: 'M5 9l7 7 7-7',
  chevL: 'M15 5l-7 7 7 7',
  chevR: 'M9 5l7 7-7 7',
  next: 'M6 5l8 7-8 7z|M18 5v14',
  prev: 'M18 5l-8 7 8 7z|M6 5v14',
  share: 'M12 3v12|M7 8l5-5 5 5|M5 13v8h14v-8',
  spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
  mic: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z|M5 11a7 7 0 0 0 14 0|M12 18v3|M9 21h6',
  bell: 'M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8|M10 21a2 2 0 0 0 4 0',
  lock: 'M6 11h12v10H6z|M9 11V7a3 3 0 0 1 6 0v4',
  unlock: 'M6 11h12v10H6z|M9 11V7a3 3 0 0 1 5.9-.7',
  store: 'M3 9l1.5-5h15L21 9|M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0|M5 12.5V20h14v-7.5|M9.5 20v-5h5v5',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z|M12 2v2|M12 20v2|M4.9 4.9l1.4 1.4|M17.7 17.7l1.4 1.4|M2 12h2|M20 12h2|M4.9 19.1l1.4-1.4|M17.7 6.3l1.4-1.4',
  moon: 'M20 13A8 8 0 1 1 11 4a6.5 6.5 0 0 0 9 9z',
  heart: 'M12 20s-7-4.3-9.3-8.6C1 8 3 4.5 6.6 4.5c2 0 3.4 1.1 4.4 2.6l1 1.5 1-1.5c1-1.5 2.4-2.6 4.4-2.6C21 4.5 23 8 21.3 11.4 19 15.7 12 20 12 20z',
  qr: 'M4 4h6v6H4z|M14 4h6v6h-6z|M4 14h6v6H4z|M14 14h3v3h-3z|M20 14h.01|M14 20h.01|M20 20h.01',
  download: 'M12 3v12|M7 10l5 5 5-5|M4 21h16',
  calendar: 'M4 6h16v14H4z|M4 10h16|M8 3v4|M16 3v4',
  search: 'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12z|M20 20l-3.8-3.8',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z|M12 7v5l3 2',
  x: 'M6 6l12 12|M18 6L6 18',
  expand: 'M8 3H3v5|M16 3h5v5|M8 21H3v-5|M16 21h5v-5',
  shrink: 'M8 3v5H3|M16 3v5h5|M8 21v-5H3|M16 21v-5h5',
  menu: 'M4 7h16|M4 12h16|M4 17h16',
  restart: 'M3 12a9 9 0 1 0 3-6.7L3 8|M3 3v5h5',
  user: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z|M4 21c1.5-4 5-6 8-6s6.5 2 8 6',
  check: 'M4 12.5l5 5L20 6.5',
  grip: 'M9 5h.01|M15 5h.01|M9 12h.01|M15 12h.01|M9 19h.01|M15 19h.01',
  mail: 'M3 6h18v12H3z|M3 7l9 6 9-6',
  shield: 'M12 3l8 3v6c0 4.5-3.2 7.6-8 9-4.8-1.4-8-4.5-8-9V6z|M9 12l2 2 4-4',
  cc: 'M3 5h18v14H3z|M10.5 10.2a2.4 2.4 0 1 0 0 3.6|M17.5 10.2a2.4 2.4 0 1 0 0 3.6',
};

/* ------------------------------------------------------------------ */
/* Theme                                                               */
/* ------------------------------------------------------------------ */
const ACCENTS = ['violet', 'cyan', 'amber', 'emerald', 'rose'];
// 'violet' slot is re-tuned to the deep-teal cinema default in CSS;
// the stored value stays 'violet' so saved preferences keep working.
const ACCENT_LABELS = { violet: 'Cinema', cyan: 'Cyan', amber: 'Amber', emerald: 'Emerald', rose: 'Rose' };
function loadTheme() {
  try {
    const t = JSON.parse(localStorage.getItem('stb_theme') || '{}');
    return { mode: t.mode === 'light' ? 'light' : 'dark', accent: ACCENTS.includes(t.accent) ? t.accent : 'violet' };
  } catch { return { mode: 'dark', accent: 'violet' }; }
}
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme.mode;
  document.documentElement.dataset.accent = theme.accent;
  localStorage.setItem('stb_theme', JSON.stringify(theme));
}

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */
const cachedUser = () => {
  try { return getToken() ? JSON.parse(localStorage.getItem('stb_cached_user') || 'null') : null; } catch { return null; }
};
const useUser = () => {
  const [user, setUserState] = useState(cachedUser);
  const [authReady, setAuthReady] = useState(() => !getToken() || !!cachedUser());
  const setUser = useCallback((next) => {
    setUserState((prev) => {
      const value = typeof next === 'function' ? next(prev) : next;
      try {
        if (value) localStorage.setItem('stb_cached_user', JSON.stringify(value));
        else localStorage.removeItem('stb_cached_user');
      } catch { /* cache is best-effort */ }
      return value;
    });
    setAuthReady(true);
  }, []);
  useEffect(() => {
    if (!getToken()) { setAuthReady(true); return; }
    let settled = false;
    const timer = setTimeout(() => { if (!settled) setAuthReady(true); }, 8000);
    api('/api/auth/me').then((d) => { settled = true; setUser(d?.user || null); })
      .catch((e) => { settled = true; if (e?.status === 401) { setToken(''); setUser(null); } })
      .finally(() => { clearTimeout(timer); setAuthReady(true); });
    return () => clearTimeout(timer);
  }, [setUser]);
  return [user, setUser, authReady];
};

/* Phone = coarse pointer + small screen, portrait OR landscape
   (landscape phones are ~844x390, so width alone would miss them). */
const PHONE_MQ = '(pointer: coarse) and (max-width: 768px), '
  + '(pointer: coarse) and (max-height: 500px) and (max-width: 1024px)';
function useIsPhone() {
  const [phone, setPhone] = useState(() => window.matchMedia?.(PHONE_MQ).matches || false);
  useEffect(() => {
    const mq = window.matchMedia(PHONE_MQ);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return phone;
}
const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches
  || window.matchMedia?.('(display-mode: fullscreen)').matches || navigator.standalone === true;
const isViewOnly = (c) => !!(c?.viewOnly || c?.access === 'view' || c?.access === 'view-only' || c?.subscribed);
const fmtDuration = (sec) => {
  if (!sec && sec !== 0) return '';
  const m = Math.round(Number(sec) / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.max(1, m)} min`;
};
const qualityLabel = (q) => (!q || q === 'auto' ? 'Auto' : `${String(q).replace(/p$/, '')}p`);
/* Custom sources: youtube | mp4 | webm | hls | embed */
const showSourceUrl = (sh) => sh?.source_url || sh?.sourceUrl || '';
const showPoster = (sh) => sh?.poster_url || sh?.posterUrl || sh?.thumbnail
  || (sh?.youtubeVideoId ? `https://i.ytimg.com/vi/${sh.youtubeVideoId}/hqdefault.jpg` : '');
function detectSourceType(url) {
  const clean = String(url || '').split(/[?#]/)[0].toLowerCase();
  if (/\.(mp4|m4v)$/.test(clean)) return 'mp4';
  if (/\.webm$/.test(clean)) return 'webm';
  if (/\.m3u8$/.test(clean)) return 'hls';
  return '';
}
const showSourceType = (sh) => sh?.source_type || sh?.sourceType
  || detectSourceType(showSourceUrl(sh))
  || (showSourceUrl(sh) ? 'embed' : 'youtube');
const seBadge = (sh) => {
  const season = sh?.season_number ?? sh?.seasonNumber;
  const ep = sh?.episode_number ?? sh?.episodeNumber;
  if (season == null && ep == null) return '';
  return `S${String(season ?? 1).padStart(2, '0')}E${String(ep ?? 1).padStart(2, '0')}`;
};
const mediaTypeOf = (sh) => sh?.media_type || sh?.mediaType || 'show';
const mediaBadge = (sh) => seBadge(sh)
  || (mediaTypeOf(sh) === 'movie' ? 'Movie' : mediaTypeOf(sh) === 'episode' ? 'Episode' : '');
function Avatar({ user, size = 34 }) {
  const [broken, setBroken] = useState(false);
  const src = user?.avatar_url || user?.avatarUrl || '';
  useEffect(() => setBroken(false), [src]);
  if (src && !broken) {
    return <img className="avatar" style={{ width: size, height: size }} src={src} alt=""
      onError={() => setBroken(true)} />;
  }
  return (
    <span className="avatar avatar-fallback" style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {(user?.name || user?.email || '?').slice(0, 1).toUpperCase()}
    </span>
  );
}
/* 403 email_unverified -> friendly message with a route to Profile. */
function GatedNotice({ error }) {
  if (!error) return null;
  if (error.code === 'email_unverified' || error.status === 403 && /verif/i.test(error.message || '')) {
    return (
      <p className="error banner" role="alert">
        <Icon d={I.mail} size={16} /> Please verify your email first to do that.
        <Link className="inline-link" to="/profile">Verify in Profile</Link>
      </p>
    );
  }
  return <p className="error banner" role="alert">{error.message || String(error)}</p>;
}
const asErr = (e) => (e instanceof Error ? e : new Error(String(e)));

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}
const fmtClock = (d) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const fmtDate = (d) => d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');
const fmtRange = (e) => (e?.startsAt ? `${fmtTime(e.startsAt)}–${fmtTime(e.endsAt)}` : '');
const entryShow = (e) => e?.show || e || null;
function progressOf(entry) {
  if (!entry) return 0;
  if (typeof entry.progress === 'number') return entry.progress > 1 ? entry.progress / 100 : entry.progress;
  const s = new Date(entry.startsAt).getTime();
  const e = new Date(entry.endsAt).getTime();
  if (!s || !e || e <= s) return 0;
  return Math.min(1, Math.max(0, (Date.now() - s) / (e - s)));
}

/** Channel logo with initial-letter fallback. */
function Logo({ channel, size = 40, className = '' }) {
  const [broken, setBroken] = useState(false);
  const src = channel?.logoUrl || channel?.logo_url || '';
  useEffect(() => setBroken(false), [src]);
  if (src && !broken) {
    return <img className={`chan-logo ${className}`} style={{ width: size, height: size }}
      src={src} alt="" onError={() => setBroken(true)} />;
  }
  return (
    <span className={`chan-logo chan-logo-fallback ${className}`} style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {(channel?.name || '?').slice(0, 1).toUpperCase()}
    </span>
  );
}
const chanLabel = (c) => (c?.channelNumber != null ? `${c.channelNumber} · ${c.name}` : c?.name || '');

/* Poster artwork: YouTube thumbnails from show ids (or ready-made URLs).
   /api/store is auth-only and carries no show thumbnails, so logged-out
   surfaces fall back to the demo-seed show ids from the server seed. */
const DEMO_POSTERS = ['aqz-KE-bpKQ', '5qap5aO4i9A', 'LXb3EKWsInQ', 'M7lc1UVf-VE'];
const posterSrc = (poster) => (!poster ? ''
  : /^https?:\/\//.test(poster) ? poster : `https://i.ytimg.com/vi/${poster}/hqdefault.jpg`);
function PosterCollage({ posters, className = '' }) {
  const list = [...new Set((posters || []).filter(Boolean))].slice(0, 12);
  if (!list.length) return <div className={`poster-collage poster-collage--empty ${className}`} aria-hidden="true" />;
  return (
    <div className={`poster-collage ${className}`} aria-hidden="true">
      {list.map((poster, i) => (
        <img key={`${poster}-${i}`} src={posterSrc(poster)} alt="" loading="lazy"
          style={{ '--i': i }} onError={(e) => { e.currentTarget.style.display = 'none'; }} />
      ))}
    </div>
  );
}
/* Simple loading placeholders (guide / store / studio). */
function SkeletonRows({ count = 4, className = '' }) {
  return (
    <div className={`skeleton-list ${className}`} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => <div key={i} className="skeleton skeleton-row" style={{ '--i': i }} />)}
    </div>
  );
}

/* Weather via Open-Meteo (no API key), cached 30 min. */
const WEATHER_LABELS = [
  [0, 'Clear sky'], [1, 'Mainly clear'], [2, 'Partly cloudy'], [3, 'Overcast'],
  [45, 'Fog'], [48, 'Fog'], [51, 'Light drizzle'], [53, 'Drizzle'], [55, 'Drizzle'],
  [61, 'Light rain'], [63, 'Rain'], [65, 'Heavy rain'], [66, 'Freezing rain'], [67, 'Freezing rain'],
  [71, 'Light snow'], [73, 'Snow'], [75, 'Heavy snow'], [77, 'Snow grains'],
  [80, 'Light showers'], [81, 'Showers'], [82, 'Heavy showers'],
  [85, 'Snow showers'], [86, 'Snow showers'], [95, 'Thunderstorm'], [96, 'Thunderstorm'], [99, 'Thunderstorm'],
];
const weatherLabel = (code) => WEATHER_LABELS.find(([c]) => c === code)?.[1] || 'Weather';
function useWeather(city = '') {
  const cacheKey = `stb_weather_${(city || 'here').toLowerCase()}`;
  const [weather, setWeather] = useState(null);
  useEffect(() => {
    let cancelled = false;
    try {
      const c = JSON.parse(localStorage.getItem(cacheKey) || 'null');
      if (c && Date.now() - c.at < 30 * 60 * 1000) { setWeather(c); return undefined; }
    } catch { /* refetch below */ }
    const fetchFor = (lat, lon) => {
      fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code`)
        .then((r) => r.json())
        .then((d) => {
          if (cancelled || !d.current) return;
          const w = {
            at: Date.now(),
            temp: Math.round(d.current.temperature_2m),
            label: weatherLabel(d.current.weather_code),
          };
          localStorage.setItem(cacheKey, JSON.stringify(w));
          setWeather(w);
        })
        .catch(() => {});
    };
    if (city) {
      fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`)
        .then((r) => r.json())
        .then((d) => {
          const hit = d.results?.[0];
          if (!cancelled && hit) fetchFor(hit.latitude, hit.longitude);
        })
        .catch(() => {});
    } else if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (p) => fetchFor(p.coords.latitude.toFixed(4), p.coords.longitude.toFixed(4)),
        () => fetchFor(51.5074, -0.1278), // London fallback
        { timeout: 4000 },
      );
    } else fetchFor(51.5074, -0.1278);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [city]);
  return weather;
}

/* ------------------------------------------------------------------ */
/* Nav: links, theme control, reminders bell, install prompt           */
/* ------------------------------------------------------------------ */
function Nav({ user, setUser, theme, onTheme, installPrompt, onInstall, isPhone }) {
  const settings = useGlobalSettings();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [bellOpen, setBellOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reminders, setReminders] = useState([]);
  const [inboxItems, setInboxItems] = useState([]);
  const [toast, setToast] = useState('');
  const toastTimer = useRef(null);

  const loadReminders = useCallback(() => {
    if (!user) return;
    api('/api/reminders').then((d) => setReminders(d.reminders || [])).catch(() => {});
    api('/api/inbox').then((d) => setInboxItems((d.items || []).filter((i) => i.kind !== 'reminder').slice(0, 4))).catch(() => {});
  }, [user]);
  useEffect(loadReminders, [loadReminders]);
  useEffect(() => { setMenuOpen(false); setBellOpen(false); }, [pathname]);

  useEffect(() => {
    if (!user) return;
    const socket = getSocket();
    const onReminder = (n) => {
      const msg = n.message || `${n.title || 'Reminder'} starts at ${fmtTime(n.startsAt)}`;
      setToast(msg);
      clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setToast(''), 8000);
      if ('Notification' in window && Notification.permission === 'granted') {
        try { new Notification(n.title || 'Telnexa reminder', { body: msg, icon: '/icon-192.png' }); } catch { /* ignore */ }
      }
      loadReminders();
    };
    socket.on('notification:reminder', onReminder);
    socket.on('notification:youtube-sync', onReminder);
    return () => {
      socket.off('notification:reminder', onReminder);
      socket.off('notification:youtube-sync', onReminder);
    };
  }, [user, loadReminders]);

  if (pathname === '/tv' || pathname === '/watch' || pathname === '/admin') return null; // player + white admin have own chrome
  const link = (to, label, icon) => (
    <Link key={to} to={to} className={pathname === to ? 'active' : ''}>
      {icon && <Icon d={icon} size={16} />}{label}
    </Link>
  );
  const links = [
    ['/tv', 'TV', I.tv],
    ['/remote', 'Remote', I.remote],
    ['/guide', 'Guide', I.guide],
    ['/search', 'Search', I.search],
    ...(settings.features.store ? [['/store', 'Store', I.store]] : []),
    ...(user?.isUploader ? [['/studio', 'Studio', I.sliders]] : []),
    ['/advertise', 'Advertise', I.spark],
    ...(['super_admin','admin','employee'].includes(user?.role) ? [['/admin', 'Admin', I.shield]] : []),
  ];
  const logout = () => { setToken(''); setUser(null); resetSocket(); setMenuOpen(false); navigate('/'); };
  const themeCtl = (
    <span className="theme-ctl" role="group" aria-label="Theme">
      <button className="icon-btn" aria-label={theme.mode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        onClick={() => onTheme({ ...theme, mode: theme.mode === 'dark' ? 'light' : 'dark' })}>
        <Icon d={theme.mode === 'dark' ? I.sun : I.moon} size={17} />
      </button>
      {ACCENTS.map((a) => (
        <button key={a} className={`accent-dot accent-${a} ${theme.accent === a ? 'on' : ''}`}
          aria-label={`${ACCENT_LABELS[a]} accent`} title={ACCENT_LABELS[a]} onClick={() => onTheme({ ...theme, accent: a })} />
      ))}
    </span>
  );
  const bell = user && (
    <span className="bell-wrap">
      <button className="icon-btn" aria-label="Reminders" aria-expanded={bellOpen}
        onClick={() => { setBellOpen(!bellOpen); loadReminders(); }}>
        <Icon d={I.bell} size={18} />
        {reminders.length > 0 && <span className="bell-count">{reminders.length}</span>}
      </button>
      {bellOpen && (
        <div className="bell-panel" role="dialog" aria-label="Your reminders">
          <h3>Reminders &amp; updates</h3>
          {reminders.length === 0 && inboxItems.length === 0 && <p className="muted small">Nothing yet. Tap the bell next to an upcoming show in the Guide.</p>}
          {inboxItems.map((i) => (
            <div key={i.id} className="reminder-row inbox-mini">
              <span className="guide-name">{i.kind === 'announcement' ? '📣' : '🎁'} {cleanBrand(i.title)}
                <small className="clamp-2">{cleanBrand(i.text)}</small>
              </span>
            </div>
          ))}
          {reminders.map((r) => (
            <div key={r.id} className="reminder-row">
              <span className="guide-name">{r.showTitle}
                <small>{r.channelName} · {r.nextStartsAt ? fmtTime(r.nextStartsAt) : ''} · {r.minutesBefore} min before</small>
              </span>
              <button className="btn btn-danger-ghost btn-sm" onClick={async () => {
                await api(`/api/reminders/${r.id}`, { method: 'DELETE' }).catch(() => {});
                loadReminders();
              }}>Delete</button>
            </div>
          ))}
          {'Notification' in window && Notification.permission !== 'granted' && (
            <button className="btn btn-glass btn-sm full" onClick={() => Notification.requestPermission()}>
              Enable browser notifications
            </button>
          )}
          <Link className="btn btn-primary btn-sm full" to="/reminders" onClick={() => setBellOpen(false)}>See all reminders &amp; updates</Link>
          <p className="muted small">Reminders pop up while the app or browser tab is open.</p>
        </div>
      )}
    </span>
  );
  return (
    <>
      <header className="nav">
        <Link to="/" className="logo"><span className="logo-mark"><img src={settings.site.logoUrl || '/telnexa-icon.png'} alt="" style={{ width: 26, height: 26, objectFit: 'contain', borderRadius: 7 }} /></span><span className="logo-word">{settings.site.name || 'Telnexa'}</span></Link>
        <nav className="nav-links" aria-label="Main">
          {links.map(([to, label]) => link(to, label))}
          {installPrompt && (
            <button className="btn btn-glass btn-sm nav-install" onClick={onInstall}>
              <Icon d={I.download} size={15} /> Install app
            </button>
          )}
          {themeCtl}
          {bell}
          {user ? (
            <>
              <Link to="/profile" className={`nav-profile ${pathname === '/profile' ? 'active' : ''}`}
                aria-label="Your profile">
                <Avatar user={user} size={32} />
                <span className="nav-user">{user.name || user.email}</span>
              </Link>
              <button className="btn btn-ghost btn-sm nav-logout" onClick={logout}>Log out</button>
            </>
          ) : <Link to="/login" className="btn btn-primary btn-sm">Login</Link>}
        </nav>
        <div className="nav-mobile-actions">
          {bell}
          {user
            ? <Link to="/profile" className="nav-profile" aria-label="Your profile"><Avatar user={user} size={34} /></Link>
            : <Link to="/login" className="btn btn-primary btn-sm">Login</Link>}
          <button className="icon-btn nav-menu-btn" aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
            <Icon d={menuOpen ? I.x : I.menu} size={19} />
          </button>
        </div>
      </header>
      {menuOpen && (
        <div className="menu-sheet" role="dialog" aria-label="Menu">
          <nav aria-label="Menu links">
            {links.map(([to, label, icon]) => link(to, label, icon))}
            {user && link('/profile', 'Profile', I.user)}
            {!user && link('/login', 'Login', I.user)}
          </nav>
          <div className="menu-sheet-foot">
            {themeCtl}
            {installPrompt && (
              <button className="btn btn-glass btn-sm" onClick={() => { setMenuOpen(false); onInstall(); }}>
                <Icon d={I.download} size={15} /> Install app
              </button>
            )}
            {user && <button className="btn btn-ghost btn-sm" onClick={logout}>Log out</button>}
          </div>
          {user && <p className="muted small menu-user">{user.name ? `${user.name} · ` : ''}{user.email}</p>}
        </div>
      )}
      {toast && <div className="app-toast" role="status"><Icon d={I.bell} size={17} /> {toast}</div>}
    </>
  );
}

/* Mobile home rows: continue watching, favourites, recent channels.
   Stored on this device; tapping opens the phone player. */
function HomeRows({ user }) {
  const settings = useGlobalSettings();
  const [prefs, setPrefs] = useState(() => loadPrefs());
  const [channels, setChannels] = useState([]);
  const navigate = useNavigate();
  useEffect(() => {
    const onPrefs = () => setPrefs(loadPrefs());
    window.addEventListener('stb-mobile-prefs', onPrefs);
    if (user) api('/api/epg').then((d) => setChannels(d.channels || [])).catch(() => {});
    return () => window.removeEventListener('stb-mobile-prefs', onPrefs);
  }, [user]);
  if (!user) return null;
  const openShow = (channelId, showId, mode = 'live') => {
    haptic(14);
    try {
      localStorage.setItem('stb_phone_tv', JSON.stringify({
        channelId, showId, mode, catchUp: mode === 'catchup',
      }));
    } catch { /* ignore */ }
    navigate('/watch');
  };
  const favs = settings.home.recommendations
    ? prefs.favourites.map((id) => channels.find((c) => c.id === id)).filter(Boolean) : [];
  const recents = settings.home.recommendations
    ? prefs.recentChannels.map((id) => channels.find((c) => c.id === id)).filter(Boolean) : [];
  const watching = settings.home.continueWatching ? prefs.continueWatching : [];
  if (!watching.length && !favs.length && !recents.length) return null;
  const channelChip = (c) => (
    <button key={c.id} type="button" className="home-chan-chip" onClick={() => openShow(c.id, entryShow(c.schedule?.now)?.id || c.shows?.[0]?.id, 'live')}>
      <Logo channel={c} size={44} />
      <span>{c.channelNumber ?? ''} {c.name}
        <small>{entryShow(c.schedule?.now)?.title || c.shows?.[0]?.title || ''}</small>
      </span>
      {prefs.favourites.includes(c.id) && <Icon d={I.heart} size={15} />}
    </button>
  );
  return (
    <section className="home-rows">
      {watching.length > 0 && (
        <>
          <div className="section-head"><p className="eyebrow">Pick up where you left off</p>
            <h2>Continue watching</h2></div>
          <div className="continue-row">
            {watching.map((w) => (
              <div key={w.showId} className="continue-card">
                <button type="button" className="continue-main"
                  onClick={() => openShow(w.channelId, w.showId, 'catchup')}>
                  {w.poster
                    ? <img src={w.poster} alt="" loading="lazy"
                        onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
                    : <span className="continue-noimg"><Icon d={I.play} size={26} /></span>}
                  <span className="continue-play"><Icon d={I.play} size={18} /></span>
                  <strong>{w.title}</strong>
                  <small>{w.channelName} · {Math.max(1, Math.round((w.dur - w.pos) / 60))} min left</small>
                  <span className="continue-progress">
                    <i style={{ width: `${w.dur ? Math.min(100, Math.round((w.pos / w.dur) * 100)) : 0}%` }} />
                  </span>
                </button>
                <button type="button" className="continue-remove" aria-label={`Remove ${w.title} from continue watching`}
                  onClick={() => { removeProgress(w.showId); setPrefs(loadPrefs()); }}>
                  <Icon d={I.x} size={14} />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
      {favs.length > 0 && (
        <>
          <div className="section-head"><p className="eyebrow">Your favourites</p>
            <h2>Favourite channels</h2></div>
          <div className="home-chan-row">{favs.map(channelChip)}</div>
        </>
      )}
      {recents.length > 0 && (
        <>
          <div className="section-head"><p className="eyebrow">Quick switch</p>
            <h2>Recent channels</h2></div>
          <div className="home-chan-row">{recents.map(channelChip)}</div>
        </>
      )}
    </section>
  );
}

/* Featured channels (admin-picked) — home row, only when some exist. */
function FeaturedRow({ user }) {
  const settings = useGlobalSettings();
  const [featured, setFeatured] = useState([]);
  useEffect(() => {
    if (!user) { setFeatured([]); return; }
    let cancelled = false;
    api('/api/store').then((d) => {
      if (!cancelled) {
        setFeatured((d.channels || []).filter((c) => c.featured && !c.hiddenFromStore));
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [user?.id]); // eslint-disable-line
  if (!settings.home.featuredRow || !featured.length) return null;
  return (
    <section className="home-rows featured-row">
      <div className="section-head">
        <p className="eyebrow"><Icon d={I.spark} size={14} /> Hand-picked</p>
        <h2>Featured channels</h2>
      </div>
      <div className="featured-scroll">
        {featured.map((c) => (
          <article key={c.id} className="featured-card">
            <Logo channel={c} size={52} />
            <span className="featured-badge">Featured</span>
            <strong>{c.channelNumber != null ? `${c.channelNumber} · ` : ''}{c.name}</strong>
            <small>{c.description || `by ${c.ownerName || 'a Telnexa user'}`}</small>
            <span className="featured-card-actions">
              <Link className="btn btn-primary btn-sm" to="/store">View in Store</Link>
              <ShareMenu channel={c} iconOnly className="btn btn-glass btn-sm share-icon-btn" />
            </span>
          </article>
        ))}
      </div>
    </section>
  );
}

function Home({ installPrompt, onInstall, isPhone, user, setUser }) {
  const [posters, setPosters] = useState(DEMO_POSTERS);
  const heroPostersRef = useRef(null);
  /* Real artwork when logged in (EPG show thumbnails, then store logos);
     curated demo posters otherwise. */
  useEffect(() => {
    if (!getToken()) return;
    let cancelled = false;
    api('/api/epg').then((d) => {
      if (cancelled) return;
      const ids = (d.channels || []).flatMap((c) => [
        entryShow(c.schedule?.now)?.youtubeVideoId,
        entryShow(c.schedule?.next)?.youtubeVideoId,
        c.shows?.[0]?.youtubeVideoId,
      ]).filter(Boolean);
      if (ids.length >= 2) { setPosters([...new Set([...ids, ...DEMO_POSTERS])].slice(0, 12)); return; }
      return api('/api/store').then((st) => {
        const logos = (st.channels || []).map((c) => c.logoUrl).filter(Boolean);
        if (!cancelled && logos.length >= 2) setPosters([...new Set([...logos, ...DEMO_POSTERS])].slice(0, 12));
      });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  /* Gentle poster parallax — fine pointers only, respects reduced motion. */
  const onHeroMove = (e) => {
    const el = heroPostersRef.current;
    if (!el || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      || window.matchMedia?.('(pointer: coarse)').matches) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width - 0.5) * 14;
    const y = ((e.clientY - r.top) / r.height - 0.5) * 10;
    el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
  };
  return (
    <main className="page page-in">
      <LiveScoreStrip />
      <section className="hero hero--cinema" onMouseMove={onHeroMove}
        onMouseLeave={() => { if (heroPostersRef.current) heroPostersRef.current.style.transform = ''; }}>
        <PosterCollage posters={posters} className="poster-collage--hero" />
        <div className="hero-glow" aria-hidden="true" />
        <div className="hero-copy">
        <p className="eyebrow"><Icon d={I.spark} size={14} /> {user ? 'Now playing · Your TV network' : 'Your own TV network'}</p>
        <h1>Your TV. Your channels.<br /><span className="grad">Your phone is the remote.</span></h1>
        <p className="hero-sub">
          Design channels and shows, open the player on any TV, and control it from your
          phone — like a real set-top box. Share a channel and it appears on their screen, live.
        </p>
        <div className="hero-cta">
          {isPhone ? (
            <>
              <Link className="btn btn-primary btn-lg" to="/tv"><Icon d={I.tv} /> Watch TV</Link>
              <Link className="btn btn-glass btn-lg" to="/remote"><Icon d={I.remote} /> Open remote</Link>
            </>
          ) : (
            <>
              <Link className="btn btn-primary btn-lg" to="/tv"><Icon d={I.tv} /> Open on TV</Link>
              <Link className="btn btn-glass btn-lg" to="/remote"><Icon d={I.remote} /> Phone remote</Link>
            </>
          )}
          <Link className="btn btn-glass btn-lg" to="/guide"><Icon d={I.guide} /> TV guide</Link>
          {installPrompt && !isPhone && (
            <button className="btn btn-glass btn-lg" onClick={onInstall}><Icon d={I.download} /> Install app</button>
          )}
        </div>
        <div className="pill-row" aria-label="Highlights">
          <span className="pill">Live TV guide</span>
          <span className="pill">Voice control</span>
          <span className="pill">Guest remotes</span>
          <span className="pill">QR pairing</span>
        </div>
        </div>
        <div className="hero-posters" ref={heroPostersRef} aria-hidden="true">
          {posters.slice(0, 4).map((poster, i) => (
            <span key={`${poster}-${i}`} className="hero-poster-wrap" style={{ '--i': i }}>
              <img className="hero-poster" src={posterSrc(poster)} alt=""
                loading="lazy"
                onError={(e) => { e.currentTarget.style.display = 'none'; }} />
            </span>
          ))}
        </div>
      </section>

      <CricketCard /><HomeRows user={user} />
      <HomeLiveRows user={user} />
      <WhatToWatchChat user={user} />
      <AiHome user={user} />
      {user && !user.isUploader && <BecomeUploader user={user} setUser={setUser} />}
      <HomeOffers user={user} />
      <FeaturedRow user={user} />
      <div className="section-head">
        <p className="eyebrow"><Icon d={I.spark} size={14} /> One box, every screen</p>
        <h2>Everything a set-top box should do</h2>
      </div>
      <div className="cards stagger">
        <Link className="card" to="/tv">
          <span className="card-icon"><Icon d={I.tv} size={24} /></span>
          <h2>{isPhone ? 'Watch on this phone' : 'TV player'}</h2>
          <p>{isPhone
            ? 'Your channels in landscape, right here in the app — seek, volume, brightness, guide and quality, without touching the real TV.'
            : 'A clean, locked full-screen player. On the TV you can only change channel and volume — everything else happens from the phone.'}</p>
          <span className="card-link">Open player →</span>
        </Link>
        <Link className="card" to="/remote">
          <span className="card-icon"><Icon d={I.remote} size={24} /></span>
          <h2>Phone remote</h2>
          <p>A remote that looks and feels like the real thing — voice control, channel numbers, quality and guest access included.</p>
          <span className="card-link">Open remote →</span>
        </Link>
        <Link className="card" to="/guide">
          <span className="card-icon"><Icon d={I.guide} size={24} /></span>
          <h2>TV guide</h2>
          <p>See what is on now and next across every channel, and set a reminder so you never miss a show.</p>
          <span className="card-link">Open guide →</span>
        </Link>
        <Link className="card" to="/store">
          <span className="card-icon"><Icon d={I.store} size={24} /></span>
          <h2>Channel store</h2>
          <p>Browse public channels other people have made and add them to your line-up in one tap — they stay view-only, always up to date.</p>
          <span className="card-link">Browse store →</span>
        </Link>
        {user?.isUploader ? (
          <Link className="card" to="/studio">
            <span className="card-icon"><Icon d={I.sliders} size={24} /></span>
            <h2>Channel studio</h2>
            <p>Create channels with logos and numbers, schedule shows, import playlists, or let Telnexa AI build a whole channel from an idea.</p>
            <span className="card-link">Design channels →</span>
          </Link>
        ) : (
          <Link className="card" to={user ? '/profile' : '/login'}>
            <span className="card-icon"><Icon d={I.sliders} size={24} /></span>
            <h2>Become an uploader</h2>
            <p>Want your own channels? Opt in as an uploader and Studio unlocks — including AI channel creation.</p>
            <span className="card-link">Become an uploader →</span>
          </Link>
        )}
      </div>

      <section className="steps">
        <div className="section-head">
          <p className="eyebrow"><Icon d={I.qr} size={14} /> Pair in seconds</p>
          <h2>Up and running in three steps</h2>
        </div>
        <ol className="stagger">
          <li><strong>Open Telnexa on the television</strong><span>Choose the TV screen there, then scan the QR code or note the pairing code.</span></li>
          <li><strong>Login on your phone → Remote</strong><span>Pair once — the phone remembers your TV.</span></li>
          <li><strong>Pick a channel</strong><span>The TV starts playing. Change channels from the sofa.</span></li>
        </ol>
      </section>
    </main>
  );
}

function Login({ setUser }) {
  const [params] = useSearchParams();
  const nextRaw = params.get('next') || '';
  const next = nextRaw.startsWith('/') && !nextRaw.startsWith('//') ? nextRaw : '/remote';
  const [form, setForm] = useState({ email: '', password: '', name: '' });
  const [isRegister, setIsRegister] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [registered, setRegistered] = useState(null); // {email, emailSent, verificationRequired}
  const [agreeTerms, setAgreeTerms] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [twoFactor, setTwoFactor] = useState(null); // {challengeToken}
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const navigate = useNavigate();
  const finishAuth = (d) => {
    if (d.twoFactorRequired) { setTwoFactor({ challengeToken: d.challengeToken }); return; }
    setToken(d.token); setUser(d.user); resetSocket();
    if (isRegister && d.verificationRequired) {
      setRegistered({ email: form.email, emailSent: d.emailSent !== false });
    } else navigate(next);
  };
  const googleCredential = useCallback(async (credential) => {
    setError(''); setBusy(true);
    try {
      const d = await api('/api/auth/google', { method: 'POST', body: { credential } });
      finishAuth(d);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [next, isRegister, form.email]);
  const submitTwoFactor = async (e) => {
    e.preventDefault(); setError(''); setBusy(true);
    try {
      const d = await api('/api/auth/2fa/verify', {
        method: 'POST',
        body: { challengeToken: twoFactor.challengeToken, code: twoFactorCode },
      });
      setTwoFactor(null); finishAuth(d);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const submit = async (e) => {
    e.preventDefault(); setError(''); setBusy(true);
    try {
      if (isRegister && !agreeTerms) { setError('Please agree to the Terms & Conditions and Privacy Policy.'); setBusy(false); return; }
      const d = await api(isRegister ? '/api/auth/register' : '/api/auth/login', {
        method: 'POST',
        body: isRegister ? { ...form, agreeTerms, turnstileToken } : { ...form, turnstileToken },
      });
      finishAuth(d);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <main className="page narrow page-in">
      <div className="auth-wrap auth-wrap--split">
        <div className="auth-copy">
          <img className="auth-logo" src="/telnexa-logo.png" alt="Telnexa — Your TV. Your Channels." /><h2>Your channels,<br />ready when you are.</h2>
          <p className="muted">Live guide, phone remote and your own TV line-up in one place.</p>
          <ul className="auth-points">
            <li>Live guide with catch-up</li>
            <li>Phone remote for your TV</li>
            <li>Public channels from the Store</li>
          </ul>
          <PosterCollage posters={DEMO_POSTERS} className="poster-collage--auth" />
        </div>
        <div className="auth-card">
        <span className="logo-mark big"><img src="/telnexa-icon.png" alt="" style={{ width: 40, height: 40, borderRadius: 10 }} /></span>
        {registered ? (
          <>
            <h1>Check your email</h1>
            {registered.emailSent ? (
              <p className="muted">
                We sent a verification link to <strong>{registered.email}</strong>.
                Tap it to verify your account — some features (like adding Store
                channels) need a verified email.
              </p>
            ) : (
              <p className="muted">
                Your account is created, but the verification email could not be
                sent — email is not configured on the server yet. Please contact
                the admin, or check the server email setup, then resend the
                verification email from your Profile.
              </p>
            )}
            <Link className="btn btn-primary btn-lg full" to={next}>Continue</Link>
            <Link className="link" to="/profile">Go to Profile to resend verification</Link>
          </>
        ) : (
          <>
            <h1>{isRegister ? 'Create your account' : 'Welcome back'}</h1>
            <p className="muted">{isRegister ? 'One account for your TV, phone remote and channels.' : 'Login to pick up the remote.'}</p>
            <form onSubmit={submit} className="form">
              {isRegister && <label>Name<input placeholder="Your name" autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>}
              <label>Email<input name="email" inputMode="email" placeholder="you@example.com" type="email" autoComplete="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
              <label>Password<input name="password" placeholder={isRegister ? '8+ characters, letter + number' : 'Your password'} type="password" autoComplete={isRegister ? 'new-password' : 'current-password'} required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
              {isRegister && (
                <label className="terms-check">
                  <input type="checkbox" checked={agreeTerms} onChange={(e) => setAgreeTerms(e.target.checked)} />
                  <span>I agree to the <Link to="/terms" target="_blank" rel="noreferrer">Terms &amp; Conditions</Link> and <Link to="/privacy" target="_blank" rel="noreferrer">Privacy Policy</Link>, and I will only add videos/images I have the right to use.</span>
                </label>
              )}
              <TurnstileWidget onToken={setTurnstileToken} />
              {error && <p className="error" role="alert">{error}</p>}
              <button className="btn btn-primary btn-lg full" disabled={busy}>{busy ? 'Please wait…' : isRegister ? 'Create account' : 'Login'}</button>
            </form>
            <GoogleButton onCredential={googleCredential} onError={setError} />
            {twoFactor && (
              <form onSubmit={submitTwoFactor} className="form">
                <h2>Two-factor code</h2>
                <p className="muted">Enter the 6-digit code from your authenticator app (or a backup code).</p>
                <label>Code<input inputMode="numeric" autoComplete="one-time-code" required
                  value={twoFactorCode} onChange={(e) => setTwoFactorCode(e.target.value)} /></label>
                <button className="btn btn-primary btn-lg full" disabled={busy}>
                  {busy ? 'Checking…' : 'Verify and login'}</button>
              </form>
            )}
            {!isRegister && <Link className="link" to="/forgot-password">Forgot your password?</Link>}
            <button className="link" onClick={() => setIsRegister(!isRegister)}>
              {isRegister ? 'Already have an account? Login' : 'New here? Create an account'}
            </button>
          </>
        )}
        </div>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ */
/* EPG rows — shared by /guide, the remote guide panel and guests      */
/* ------------------------------------------------------------------ */
function EpgRows({ channels, activeChannelId, onSelect, onRemind, minutes, favourites, onToggleFavourite, showShare }) {
  if (!channels.length) return <p className="muted">No channels yet.</p>;
  return (
    <div className="epg stagger">
      {channels.map((c) => {
        const sch = c.schedule || {};
        const nowE = sch.now;
        const nextE = sch.next;
        const upcoming = (sch.upcoming || []).slice(0, 4);
        const active = activeChannelId === c.id;
        return (
          <div key={c.id} className={`epg-row ${active ? 'active' : ''}`}
            onClick={() => onSelect?.(c)} role={onSelect ? 'button' : undefined} tabIndex={onSelect ? 0 : undefined}
            onKeyDown={(e) => { if (onSelect && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onSelect(c); } }}>
            <div className="epg-chan">
              <span className="epg-num">{c.channelNumber ?? '–'}</span>
              <Logo channel={c} size={42} />
              <span className="guide-name">{c.name}
                <small>{c.description || c.myRole || ''}</small>
                {isViewOnly(c) && <span className="viewonly-badge">Public · View only</span>}
                {c.featured && <span className="featured-badge">Featured</span>}
              </span>
              {active && <span className="live-pill">ON AIR</span>}
              {showShare && (
                <ShareMenu channel={c} iconOnly className="fav-btn share-row-btn" />
              )}
              <ChannelBell channelId={c.id} channelName={c.name} />
              {onToggleFavourite && (
                <button type="button" className={`fav-btn ${favourites?.includes(c.id) ? 'on' : ''}`}
                  aria-label={`${favourites?.includes(c.id) ? 'Remove' : 'Add'} ${c.name} ${favourites?.includes(c.id) ? 'from' : 'to'} favourites`}
                  aria-pressed={!!favourites?.includes(c.id)}
                  onClick={(e) => { e.stopPropagation(); onToggleFavourite(c.id); }}>
                  <Icon d={I.heart} size={17} />
                </button>
              )}
            </div>
            <div className="epg-now">
              {nowE ? <>
                <span className="epg-tag">NOW</span>
                {showPoster(entryShow(nowE)) && (
                  <img className="epg-poster" src={showPoster(entryShow(nowE))} alt="" loading="lazy"
                    onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                )}
                <strong>{entryShow(nowE)?.title || '—'}
                  {mediaBadge(entryShow(nowE)) && <span className="se-badge">{mediaBadge(entryShow(nowE))}</span>}
                </strong>
                <span className="epg-time">{fmtRange(nowE)}</span>
                <span className="epg-progress"><i style={{ width: `${Math.round(progressOf(nowE) * 100)}%` }} /></span>
              </> : <span className="muted">{c.shows?.[0] ? `First show: ${c.shows[0].title}` : 'Nothing scheduled'}</span>}
            </div>
            <div className="epg-next">
              {nextE && (
                <p className="epg-up">
                  <span className="epg-tag next">NEXT</span> {entryShow(nextE)?.title} <span className="epg-time">{fmtRange(nextE)}</span>
                  {onRemind && entryShow(nextE) && (
                    <button className="bell-btn" aria-label={`Remind me ${minutes} minutes before ${entryShow(nextE).title}`}
                      title={`Reminder ${minutes} min before`}
                      onClick={(e) => { e.stopPropagation(); onRemind(entryShow(nextE), c); }}>
                      <Icon d={I.bell} size={15} />
                    </button>
                  )}
                </p>
              )}
              {upcoming.map((u, i) => {
                const s = entryShow(u);
                if (!s) return null;
                return (
                  <p key={s.id || i} className="epg-up">
                    <span className="epg-time">{fmtTime(u.startsAt) || s.scheduleTime || ''}</span> {s.title}
                    {onRemind && (
                      <button className="bell-btn" aria-label={`Remind me ${minutes} minutes before ${s.title}`}
                        title={`Reminder ${minutes} min before`}
                        onClick={(e) => { e.stopPropagation(); onRemind(s, c); }}>
                        <Icon d={I.bell} size={15} />
                      </button>
                    )}
                  </p>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ReminderMinutes({ minutes, setMinutes }) {
  return (
    <label className="reminder-min">Remind me
      <select aria-label="Reminder minutes before" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
        <option value={5}>5 min before</option>
        <option value={15}>15 min before</option>
        <option value={30}>30 min before</option>
      </select>
    </label>
  );
}

async function createReminder(show, channel, minutes, setNotice, setError) {
  try {
    await api('/api/reminders', { method: 'POST', body: { showId: show.id, minutesBefore: minutes } });
    setNotice(`Reminder set: ${show.title} on ${channel.name}, ${minutes} minutes before.`);
    setError('');
  } catch (err) { setError(err.message); }
}

/* ------------------------------------------------------------------ */
function Store({ user }) {
  const [q, setQ] = useState('');
  const [channels, setChannels] = useState([]);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');
  const [loading, setLoading] = useState(true);
  const [info, setInfo] = useState(null);

  const load = useCallback((query) => {
    setLoading(true); setError(null);
    api(`/api/store${query ? `?q=${encodeURIComponent(query)}` : ''}`)
      .then((d) => { setChannels(d.channels || []); setError(null); })
      .catch((e) => setError(asErr(e)))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(''); }, [load]);
  useEffect(() => {
    const t = setTimeout(() => load(q.trim()), 350);
    return () => clearTimeout(t);
  }, [q, load]);

  const add = async (c) => {
    setBusyId(c.id); setError(null); setNotice('');
    try {
      await api(`/api/store/${c.id}/add`, { method: 'POST', body: {} });
      trackEvent('store_add', { channelId: c.id });
      setChannels((cs) => cs.map((x) => (x.id === c.id ? { ...x, subscribed: true, viewOnly: true } : x)));
      setNotice(`“${c.name}” added to your channels (view only). Find it in your guide and remote.`);
    } catch (err) { setError(asErr(err)); } finally { setBusyId(''); }
  };
  const remove = async (c) => {
    setBusyId(c.id); setError(null); setNotice('');
    try {
      await api(`/api/channels/${c.id}/subscription`, { method: 'DELETE' });
      setChannels((cs) => cs.map((x) => (x.id === c.id ? { ...x, subscribed: false } : x)));
      setNotice(`“${c.name}” removed from your channels.`);
    } catch (err) { setError(asErr(err)); } finally { setBusyId(''); }
  };
  return (
    <main className="page page-in">
      <div className="page-head section-head">
        <div>
          <p className="eyebrow"><Icon d={I.store} size={14} /> Channel store</p>
          <h1>Public channels</h1>
          <p className="muted">Channels other people have made public. Adding one puts it in your line-up as view-only — it stays up to date with the owner’s shows, and you can remove it any time.</p>
        </div>
        {user?.isUploader && <Link className="btn btn-glass" to="/studio">Open Studio</Link>}
      </div>
      <div className="row store-search">
        <label className="guide-search store-search-field">
          <Icon d={I.search} size={16} />
          <input aria-label="Search public channels" placeholder="Search public channels…" value={q}
            onChange={(e) => setQ(e.target.value)} />
          {q && <button type="button" aria-label="Clear search" onClick={() => setQ('')}><Icon d={I.x} size={14} /></button>}
        </label>
      </div>
      {/* one state only: error (with Retry) OR empty OR grid — never error+empty together */}
      {!loading && error && channels.length === 0 && (
        <div className="store-error"><EmptyState title="Couldn’t load the Store"
          text="The server didn’t answer just now — it may be waking up. Your channels are safe."
          onAction={() => load(q.trim())} actionLabel="Retry" /></div>
      )}
      {error && channels.length > 0 && <GatedNotice error={error} />}
      {notice && <p className="notice banner" role="status">{notice} <Link className="inline-link" to="/guide">Open guide</Link></p>}
      {loading && channels.length === 0 && <SkeletonRows count={3} className="skeleton-grid" />}
      {channels.some((c) => c.featured && !c.hiddenFromStore) && (
        <section className="featured-row store-featured">
          <div className="section-head">
            <p className="eyebrow"><Icon d={I.spark} size={14} /> Hand-picked</p>
            <h2>Featured</h2>
          </div>
          <div className="featured-scroll">
            {channels.filter((c) => c.featured && !c.hiddenFromStore).map((c) => (
              <article key={`f-${c.id}`} className="featured-card">
                <Logo channel={c} size={52} />
                <span className="featured-badge">Featured</span>
                <strong>{c.channelNumber != null ? `${c.channelNumber} · ` : ''}{c.name}</strong>
                <small>{c.description || `by ${c.ownerName || 'a Telnexa user'} · ${c.showCount ?? 0} shows`}</small>
                <span className="featured-card-actions">
                  {c.isMine || c.isOwner
                    ? <button className="btn btn-ghost btn-sm" disabled>Your channel</button>
                    : !user
                      ? <Link className="btn btn-primary btn-sm" to="/login?next=%2Fstore">Login to add</Link>
                      : c.subscribed
                        ? <span className="added-pill"><Icon d={I.check} size={14} /> Added</span>
                        : <button className="btn btn-primary btn-sm" disabled={busyId === c.id}
                            onClick={() => add(c)}>{busyId === c.id ? 'Adding…' : 'Add to my channels'}</button>}
                  <ShareMenu channel={c} iconOnly className="btn btn-glass btn-sm share-icon-btn" />
                </span>
              </article>
            ))}
          </div>
        </section>
      )}
      {!loading && !error && channels.length === 0 && <EmptyState title="No public channels found" text={q ? `Nothing matches “${q}”. Try another search.` : user ? 'Make one of yours public in Studio to share it here.' : 'Public channels will appear here. Login to add channels to your line-up.'} actionTo={user?.isUploader ? '/studio' : user ? '/guide' : '/login?next=%2Fstore'} actionLabel={user?.isUploader ? 'Open Studio' : user ? 'Open guide' : 'Login'} />}
      <div className="store-grid stagger">
        {channels.filter((c) => !c.hiddenFromStore).map((c) => {
          const mine = c.isMine || c.isOwner;
          const added = c.subscribed || (isViewOnly(c) && !mine && c.access);
          const premium = !!(c.premiumOnly || c.premium_only);
          const price = c.priceLabel || c.price || null;
          return (
            <article key={c.id} className="store-card store-card--compact">
              <div className="store-card-top">
                <Logo channel={c} size={48} />
                <div className="store-card-title">
                  <h2>{c.name}</h2>
                  <p className="muted small">{c.channelNumber != null ? `CH ${c.channelNumber} · ` : ''}{c.showCount ?? 0} shows{c.category ? ` · ${c.category}` : ''}</p>
                </div>
                <span className={`plan-badge ${premium ? 'premium' : 'free'}`}>
                  {premium ? `Premium${price ? ` · ${price}` : ''}` : 'Free'}
                </span>
              </div>
              <div className="store-card-actions">
                {mine ? (
                  <span className="added-pill" title="Your channel">✓ Yours</span>
                ) : !user ? (
                  <Link className="store-add-btn" to="/login?next=%2Fstore" aria-label={`Login to add ${c.name}`}>＋ Add</Link>
                ) : added ? (
                  <button type="button" className="store-add-btn added" disabled={busyId === c.id}
                    title="Added — tap to remove" aria-label={`${c.name} added, tap to remove`}
                    onClick={() => remove(c)}>{busyId === c.id ? '…' : '✓ Added'}</button>
                ) : (
                  <button type="button" className="store-add-btn" disabled={busyId === c.id}
                    aria-label={`Add ${c.name} to my channels`} onClick={() => add(c)}>
                    {busyId === c.id ? 'Adding…' : '＋ Add'}</button>
                )}
                <span className="store-icon-actions">
                  {user && <ChannelBell channelId={c.id} channelName={c.name} />}
                  <ShareMenu channel={c} iconOnly className="store-icon-btn" />
                  <button type="button" className="store-icon-btn" aria-label={`About ${c.name}`}
                    title="About this channel" onClick={() => setInfo(c)}>i</button>
                </span>
              </div>
            </article>
          );
        })}
      </div>
      {info && (
        <div className="modal-backdrop" role="presentation" onClick={() => setInfo(null)}>
          <section className="modal-card store-info" role="dialog" aria-modal="true" aria-label={`About ${info.name}`}
            onClick={(e) => e.stopPropagation()}>
            <div className="store-card-top">
              <Logo channel={info} size={52} />
              <div className="store-card-title"><h2>{info.name}</h2>
                <p className="muted small">{info.channelNumber != null ? `Channel ${info.channelNumber} · ` : ''}by {info.ownerName || 'a Telnexa user'} · {info.showCount ?? 0} shows</p></div>
              <button type="button" className="store-icon-btn" aria-label="Close" onClick={() => setInfo(null)}>×</button>
            </div>
            <span className={`plan-badge ${(info.premiumOnly || info.premium_only) ? 'premium' : 'free'}`}>
              {(info.premiumOnly || info.premium_only) ? 'Premium channel' : 'Free channel'}</span>
            <p>{cleanBrand(info.description) || 'No description yet.'}</p>
            <p className="muted small">Public · view-only in your line-up. It stays up to date with the owner's shows.</p>
          </section>
        </div>
      )}
    </main>
  );
}

/* ------------------------------------------------------------------ */
let ytApiPromise = null;
function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (!ytApiPromise) {
    ytApiPromise = new Promise((resolve) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(window.YT); };
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(tag);
    });
  }
  return ytApiPromise;
}
const QUALITY_MAP = { auto: 'default', 360: 'medium', 480: 'large', 720: 'hd720', 1080: 'hd1080' };
const QUALITY_REVERSE = { tiny: '144', small: '240', medium: '360', large: '480', hd720: '720', hd1080: '1080', hd1440: '1440', hd2160: '2160', default: 'auto' };
const DEFAULT_SAVER = { enabled: true, delayMinutes: 5, clock24: true, showWeather: true, city: '', showPhotos: true, photoStyle: 'slideshow', showPairing: true };
const normSaver = (v) => ({ ...DEFAULT_SAVER, ...(v || {}) });
const fmtSaverClock = (d, clock24) => (clock24 === false
  ? d.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true })
  : fmtClock(d));

function ScreensaverExtras({ weather, clock, pairingCode, settings }) {
  const cfg = normSaver(settings);
  return (
    <>
      <div className="saver-clock">{fmtSaverClock(clock, cfg.clock24)}</div>
      <p className="saver-date">
        {fmtDate(clock)}
        {cfg.showWeather && weather ? ` · ${weather.temp}°C · ${weather.label}${cfg.city ? ` in ${cfg.city}` : ''}` : ''}
      </p>
      {cfg.showPairing && pairingCode && <p className="saver-pair">Pairing code <strong>{pairingCode}</strong></p>}
    </>
  );
}

function TvScreen({ user }) {
  const [state, setState] = useState(null); // nowPlaying payload
  const [controlsOn, setControlsOn] = useState(true);
  const [osdOn, setOsdOn] = useState(false);
  const [soundOn, setSoundOn] = useState(false); // browsers require a tap before sound
  const [toast, setToast] = useState('');
  const [qrUrl, setQrUrl] = useState('');
  const [saverOn, setSaverOn] = useState(false);
  const [saverCfg, setSaverCfg] = useState(DEFAULT_SAVER);
  const [actualQuality, setActualQuality] = useState('');
  const [saverSeed, setSaverSeed] = useState(1);
  const [saverImgOk, setSaverImgOk] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fsDismissed, setFsDismissed] = useState(false);
  const [cursorHidden, setCursorHidden] = useState(false);
  const [tvError, setTvError] = useState('');
  const [pingFlash, setPingFlash] = useState(null);
  const [tvCursor, setTvCursor] = useState(null);
  const [tvSearch, setTvSearch] = useState('');
  // v10.10 pre-roll sequencing on TV (v10.11.2: these states live in
  // TvScreen — they were mistakenly declared in Nav, crashing /tv blank).
  const [adDone, setAdDone] = useState(false);
  const adGateOpen = adsOffUser(user) || adDone; // v11.4.2 ad-free skips pre-roll
  const adGateRef = useRef(false); adGateRef.current = adGateOpen;
  const clock = useClock();
  const weather = useWeather(saverCfg.showWeather ? saverCfg.city : '');
  const tvIdRef = useRef(localStorage.getItem('stb_tv_id') || '');
  const playerRef = useRef(null);
  const playerReadyRef = useRef(false);
  const currentVideoRef = useRef('');
  const mountRef = useRef(null);
  const stateRef = useRef(null);
  const soundRef = useRef(false);
  const hideTimer = useRef(null);
  const osdTimer = useRef(null);
  const toastTimer = useRef(null);
  const lastActivityRef = useRef(Date.now());
  const qualityReloadRef = useRef('');
  const restartSeenRef = useRef(null);
  const navigate = useNavigate();
  const lastActorRef = useRef(null);
  const rootRef = useRef(null);
  const cursorTimer = useRef(null);
  const wakeLockRef = useRef(null);
  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const currentSourceRef = useRef('');
  const fsTriedRef = useRef(false); // auto-fullscreen is attempted once, on first interaction
  const fsPendingRef = useRef(false);
  const skewRef = useRef(0); // serverNow - clientNow (v8.0.2 live clock)
  const serverNowMs = useCallback(() => Date.now() + skewRef.current, []);
  stateRef.current = state;
  soundRef.current = soundOn;
  /* Captions: OFF unless the owner opted in (account pref, owner field
     in the TV payload, or this TV device's saved pref). */
  const [captionsPref] = useCaptions(user);
  const ownerCaptions = state?.captionsEnabled ?? state?.owner?.captionsEnabled
    ?? state?.ownerCaptionsEnabled;
  const captionsOn = typeof ownerCaptions === 'boolean' ? ownerCaptions : captionsPref;
  const captionsRef = useRef(false);
  captionsRef.current = captionsOn;
  useEffect(() => {
    applyCaptionsSoon(playerRef.current, captionsOn);
    applyCaptionsToVideo(videoRef.current, captionsOn);
  }, [captionsOn]);

  const playback = state?.playback;
  const adChannelRef = useRef(null);
  useEffect(() => {
    const cid = playback?.channelId || state?.channel?.id || null;
    if (cid && adChannelRef.current && adChannelRef.current !== cid) setAdDone(false);
    if (cid) adChannelRef.current = cid;
  }, [playback?.channelId, state?.channel?.id]);
  const show = state?.shows?.find((s) => s.id === playback?.showId)
    || entryShow(state?.schedule?.now) || state?.shows?.[0];
  const sourceType = show ? showSourceType(show) : 'youtube';
  const isYouTube = sourceType === 'youtube';
  usePlaybackAnalytics({
    channelId: playback?.channelId || state?.channel?.id,
    showId: show?.id,
    playing: !!playback?.playing,
  });

  const showToast = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 4000);
  }, []);

  const wake = useCallback(() => {
    setSaverOn(false);
    lastActivityRef.current = Date.now(); // restart the idle countdown
    setControlsOn(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setControlsOn(false), 3500);
    setCursorHidden(false);
    clearTimeout(cursorTimer.current);
    cursorTimer.current = setTimeout(() => setCursorHidden(true), 3000);
  }, []);

  /* Fullscreen: browsers block auto-fullscreen, so we ask on the prompt,
     on the first pointer/key interaction, and via F / Enter / the button
     in the auto-hiding controls. */
  const enterFullscreen = useCallback(async () => {
    const el = rootRef.current;
    if (!el || fsPendingRef.current || document.fullscreenElement || document.webkitFullscreenElement) return;
    fsPendingRef.current = true;
    try {
      if (el.requestFullscreen) await el.requestFullscreen();
      else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
      else showToast('Fullscreen is not supported in this browser — try Add to Home Screen for a full-screen app.');
    } catch { /* user/browser declined; the prompt and button remain available */ }
    finally { fsPendingRef.current = false; }
  }, [showToast]);
  const toggleFullscreen = useCallback(async () => {
    setSoundOn(true);
    wake();
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      try { await (document.exitFullscreen?.() || document.webkitExitFullscreen?.()); } catch { /* ignore */ }
    } else {
      fsTriedRef.current = true;
      await enterFullscreen();
    }
  }, [enterFullscreen, wake]);
  useEffect(() => {
    const onChange = () => setIsFullscreen(!!(document.fullscreenElement || document.webkitFullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('webkitfullscreenchange', onChange);
    onChange();
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      document.removeEventListener('webkitfullscreenchange', onChange);
    };
  }, []);
  /* Keep the TV awake while this screen is open (best effort). */
  useEffect(() => {
    let released = false;
    const acquire = async () => {
      try {
        if (navigator.wakeLock && document.visibilityState === 'visible' && !wakeLockRef.current) {
          wakeLockRef.current = await navigator.wakeLock.request('screen');
          wakeLockRef.current?.addEventListener?.('release', () => { wakeLockRef.current = null; });
        }
      } catch { /* wake lock unavailable / denied — playback continues regardless */ }
    };
    const onVisible = () => { if (!released) acquire(); };
    acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      released = true;
      document.removeEventListener('visibilitychange', onVisible);
      try { wakeLockRef.current?.release(); } catch { /* ignore */ }
      wakeLockRef.current = null;
    };
  }, []);
  /* First pointer interaction doubles as the fullscreen request
     (unless the prompt was dismissed — then only explicit taps count). */
  const firstInteraction = (e) => {
    if (fsTriedRef.current || fsDismissed || isFullscreen) return;
    if (e.target?.closest?.('.tv-fullscreen-dismiss')) return;
    fsTriedRef.current = true;
    enterFullscreen();
  };

  /* Join TV room, load current state */
  useEffect(() => {
    let cleanup = () => {};
    (async () => { try {
      let tvId = tvIdRef.current;
      if (tvId) {
        try { setState(await api(`/api/tvs/${tvId}/now`)); } catch { tvId = ''; }
      }
      if (!tvId) {
        const d = await api('/api/tvs', { method: 'POST', body: { name: 'Living room TV' } });
        tvId = d.tv.id;
        localStorage.setItem('stb_tv_id', tvId);
        setState(await api(`/api/tvs/${tvId}/now`));
      }
      tvIdRef.current = tvId;
      const socket = getSocket();
      socket.emit('tv:join', tvId);
      const onPlayback = (payload) => payload?.tv?.id === tvId && setState(payload);
      const onClaimed = () => api(`/api/tvs/${tvId}/now`).then(setState).catch(() => {});
      const onSaverSettings = (cfg) => setSaverCfg(normSaver(cfg?.screensaver || cfg));
      const onSaverShow = () => setSaverOn(true); // Studio "Show on TV now" test
      const onYtSync = (n) => { if (n?.message) showToast(n.message); };
      socket.on('playback:change', onPlayback);
      socket.on('tv:claimed', onClaimed);
      socket.on('screensaver:settings', onSaverSettings);
      socket.on('screensaver:show', onSaverShow);
      socket.on('notification:youtube-sync', onYtSync);
      // v10.10 find-my-TV / cursor / search typing / scenes
      const onPingTv = (d) => {
        setPingFlash(d || {});
        setTimeout(() => setPingFlash(null), 8000);
        socket.emit('remote:ping-back', { tvId });
      };
      const onCursor = (d) => {
        setTvCursor((cur) => {
          const base = cur || { x: window.innerWidth / 2, y: window.innerHeight / 2 };
          return {
            x: Math.max(20, Math.min(window.innerWidth - 20, base.x + (d?.dx || 0))),
            y: Math.max(20, Math.min(window.innerHeight - 20, base.y + (d?.dy || 0))),
          };
        });
        wake();
      };
      const onSearch = (d) => { setTvSearch(String(d?.text || '')); wake(); };
      const onScene = (d) => showToast(`🎬 ${d?.name || 'Scene'} · lights ${d?.lights || 'keep'} · subtitles ${d?.subtitle || 'off'}`);
      socket.on('remote:ping-tv', onPingTv);
      socket.on('remote:cursor', onCursor);
      socket.on('remote:search-text', onSearch);
      socket.on('remote:scene', onScene);
      socket.emit('remote:presence', { tvId, role: 'tv' });
      setTvError('');
      cleanup = () => {
        socket.off('playback:change', onPlayback);
        socket.off('tv:claimed', onClaimed);
        socket.off('screensaver:settings', onSaverSettings);
        socket.off('screensaver:show', onSaverShow);
        socket.off('notification:youtube-sync', onYtSync);
        socket.off('remote:ping-tv', onPingTv);
        socket.off('remote:cursor', onCursor);
        socket.off('remote:search-text', onSearch);
        socket.off('remote:scene', onScene);
      };
      } catch (e) { setTvError(e?.message || 'Could not connect this TV.'); }
    })();
    wake();
    return () => cleanup();
  }, [wake]);

  useEffect(() => {
    if (state?.screensaver) setSaverCfg(normSaver(state.screensaver));
  }, [state?.screensaver]);

  /* v8.0.2: keep the broadcast clock fresh. Every payload carries
     serverNow; skew-correct so TV joins/drifts to the same live edge
     as the phone regardless of this device's clock. */
  useEffect(() => {
    if (state?.serverNow) skewRef.current = serverSkewMs(state.serverNow);
  }, [state?.serverNow]);

  /* Boundary rollover + drift resync: refetch now-playing regularly
     while playing so a programme change (or a stale stored show)
     can never leave the TV on the wrong programme. The server
     resolves the guide's ON NOW programme in every payload. */
  useEffect(() => {
    if (!playback?.playing) return undefined;
    const t = setInterval(() => {
      if (document.hidden) return; // v11.4.5: hidden tab needs no resync
      const tvId = tvIdRef.current;
      if (tvId) api(`/api/tvs/${tvId}/now`).then(setState).catch(() => {});
    }, 15000);
    return () => clearInterval(t);
  }, [playback?.playing]);

  /* QR code for pairing: scan with phone -> /remote?pair=CODE */
  const pairingCode = state?.tv?.pairingCode;
  useEffect(() => {
    if (!pairingCode) return;
    QRCode.toDataURL(`${window.location.origin}/remote?pair=${pairingCode}`,
      { width: 320, margin: 1, color: { dark: '#0b0c20', light: '#ffffff' } })
      .then(setQrUrl).catch(() => setQrUrl(''));
  }, [pairingCode]);

  /* Who's controlling: toast on actor change (skip first load + TV itself) */
  useEffect(() => {
    const actor = state?.lastActor;
    const key = actor ? `${actor.name}|${actor.action}|${actor.at}` : '';
    if (!key) return;
    if (lastActorRef.current === null) { lastActorRef.current = key; return; }
    if (lastActorRef.current === key) return;
    lastActorRef.current = key;
    if (actor.name === 'TV') return;
    if (actor.name === 'Schedule') {
      const title = entryShow(state?.schedule?.now)?.title || show?.title;
      if (title) showToast(`Now: ${title}`);
    } else {
      showToast(`${actor.name}: ${actor.action}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.lastActor]);

  /* Screensaver: activates after the configured delay whenever nothing
     is playing (paused, idle, or no channel/show at all — the old code
     required a show, so an idle TV never showed it). Wakes on any
     command (playback change), tap, key or mouse move via wake(). */
  const prevUpdatedRef = useRef(undefined);
  useEffect(() => {
    const changed = prevUpdatedRef.current !== undefined
      && prevUpdatedRef.current !== playback?.updatedAt;
    prevUpdatedRef.current = playback?.updatedAt;
    if (playback?.playing) setSaverOn(false);
    else if (changed) { setSaverOn(false); lastActivityRef.current = Date.now(); }
  }, [playback?.playing, playback?.updatedAt]);
  useEffect(() => {
    const t = setInterval(() => {
      if (!saverCfg.enabled || playback?.playing) return;
      const delayMs = Number(saverCfg.delayMinutes || 0) * 60000;
      if (delayMs > 0 && Date.now() - lastActivityRef.current >= delayMs) setSaverOn(true);
    }, 1000);
    return () => clearInterval(t);
  }, [saverCfg.enabled, saverCfg.delayMinutes, playback?.playing]);
  useEffect(() => {
    if (!saverOn) return;
    setSaverImgOk(true);
    const t = setInterval(() => { setSaverSeed((x) => x + 1); setSaverImgOk(true); }, 30000);
    return () => clearInterval(t);
  }, [saverOn]);

  /* Apply playback state to the embedded player (programmatically only) */
  const applyToPlayer = useCallback(() => {
    const st = stateRef.current;
    if (!st) return;
    // Pre-roll gate: main video must not load/play behind the ad.
    if (!adGateRef.current && st.playback?.playing) {
      try { playerRef.current?.pauseVideo?.(); } catch { /* ignore */ }
      try { videoRef.current?.pause?.(); } catch { /* ignore */ }
      return;
    }
    const pb = st.playback;
    const cur = st.shows?.find((s) => s.id === pb?.showId) || entryShow(st.schedule?.now) || st.shows?.[0];
    if (!cur) return;
    const type = showSourceType(cur);
    if (type !== 'youtube') {
      // Pause the YouTube player if it was running, drive <video> instead.
      try { playerRef.current?.pauseVideo?.(); } catch { /* ignore */ }
      const video = videoRef.current;
      if (!video || type === 'embed') return; // embeds are display-only (shielded)
      applyCaptionsToVideo(video, captionsRef.current);
      const url = showSourceUrl(cur);
      video.volume = normalizeVolumeState(pb).volume / 100;
      video.muted = !!(pb?.muted || !soundRef.current);
      const playPause = () => {
        if (pb?.playing) video.play?.().catch(() => {});
        else video.pause?.();
      };
      if (currentSourceRef.current !== url) {
        currentSourceRef.current = url;
        // Join at the broadcast position (recomputed at metadata time,
        // not captured stale) — opening the TV never restarts a show.
        const seek = () => {
          const offset = broadcastStartSec({
            payload: stateRef.current, showId: cur.id, serverNowMs: serverNowMs(),
          });
          if (offset) { try { video.currentTime = offset; } catch { /* ignore */ } }
        };
        if (type === 'hls' && !video.canPlayType('application/vnd.apple.mpegurl')) {
          import('hls.js').then(({ default: Hls }) => {
            if (currentSourceRef.current !== url) return;
            hlsRef.current?.destroy();
            if (!Hls.isSupported()) { showToast('HLS playback is not supported in this browser.'); return; }
            const hls = new Hls();
            hlsRef.current = hls;
            hls.loadSource(url);
            hls.attachMedia(video);
            hls.on(Hls.Events.MANIFEST_PARSED, () => { seek(); playPause(); });
            hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => {
              const h = hls.levels?.[data.level]?.height;
              if (h) {
                setActualQuality(String(h));
                getSocket().emit('tv:quality', { tvId: tvIdRef.current, quality: String(h) });
              }
            });
            hls.on(Hls.Events.ERROR, (_e, data) => {
              if (data?.fatal) showToast('This stream could not be played — it may block playback from other sites (CORS) or be offline.');
            });
          }).catch(() => showToast('HLS player failed to load.'));
        } else {
          hlsRef.current?.destroy(); hlsRef.current = null;
          video.src = url;
          video.addEventListener('loadedmetadata', seek, { once: true });
        }
      }
      // HLS quality levels where available.
      if (type === 'hls' && hlsRef.current?.levels?.length) {
        const wanted = String(pb?.quality || 'auto');
        if (wanted === 'auto') hlsRef.current.currentLevel = -1;
        else {
          const idx = hlsRef.current.levels.findIndex((l) => String(l.height) === wanted);
          if (idx >= 0) hlsRef.current.currentLevel = idx;
        }
      }
      // Drift / resume: while playing live, stay on the live edge.
      if (pb?.playing && broadcastModeOf(st) === MODE_LIVE && video.readyState >= 1) {
        const prog = broadcastProgrammeOf(st);
        if (prog?.showId === cur.id) {
          const action = driftAction({
            mode: MODE_LIVE, playing: true,
            actualPos: video.currentTime || 0,
            expectedPos: expectedLivePosSec({
              programme: prog, serverNowMs: serverNowMs(),
              videoDurationSec: video.duration || cur.durationSec || 0,
            }),
          });
          if (action.type === 'seek') { try { video.currentTime = action.to; } catch { /* ignore */ } }
        }
      }
      playPause();
      return;
    }
    const player = playerRef.current;
    if (!player || !playerReadyRef.current) return;
    const quality = QUALITY_MAP[pb?.quality] || 'default';
    try {
      if (currentVideoRef.current !== cur.youtubeVideoId) {
        currentVideoRef.current = cur.youtubeVideoId;
        const offset = broadcastStartSec({
          payload: st, showId: cur.id, serverNowMs: serverNowMs(),
        });
        const arg = { videoId: cur.youtubeVideoId, startSeconds: offset, suggestedQuality: quality };
        if (pb?.playing) player.loadVideoById(arg);
        else player.cueVideoById(arg);
      } else if (pb?.playing) {
        // Resume / drift: jump back to the live edge first (like the
        // phone), so pause or a slow start never leaves TV behind.
        if (broadcastModeOf(st) === MODE_LIVE) {
          const prog = broadcastProgrammeOf(st);
          if (prog?.showId === cur.id) {
            let actual = NaN; let dur = cur.durationSec || 0;
            try { actual = player.getCurrentTime?.(); dur = player.getDuration?.() || dur; } catch { /* ignore */ }
            const action = driftAction({
              mode: MODE_LIVE, playing: true, actualPos: actual,
              expectedPos: expectedLivePosSec({
                programme: prog, serverNowMs: serverNowMs(), videoDurationSec: dur,
              }),
            });
            if (action.type === 'seek') { try { player.seekTo(action.to, true); } catch { /* ignore */ } }
          }
        }
        player.playVideo();
      } else player.pauseVideo();
      player.setPlaybackQuality?.(quality);
      try { player.setPlaybackQualityRange?.(quality, quality); } catch { /* older embeds */ }
      const wantVol = normalizeVolumeState(pb).volume;
      player.setVolume(wantVol);
      if (pb?.muted || !soundRef.current) player.mute(); else player.unMute();
      // Read back and correct once if the player drifted (v10 exact volume).
      try {
        const actual = player.getVolume?.();
        if (typeof actual === 'number' && Math.abs(actual - wantVol) > 1) player.setVolume(wantVol);
      } catch { /* ignore */ }
      applyCaptionsSoon(player, captionsRef.current);
    } catch { /* player not ready yet; onReady reapplies */ }
  }, [showToast, serverNowMs]);

  /* Create the player once a YouTube show exists */
  useEffect(() => {
    if (!adGateOpen) return; // ad first — do not create/load main player
    if (!show || !isYouTube || playerRef.current) return;
    let cancelled = false;
    loadYouTubeApi().then((YT) => {
      if (cancelled || playerRef.current || !mountRef.current) return;
      playerRef.current = new YT.Player(mountRef.current, {
        width: '100%', height: '100%',
        videoId: show.youtubeVideoId,
        playerVars: {
          autoplay: 1, controls: 0, modestbranding: 1, rel: 0, disablekb: 1,
          fs: 0, iv_load_policy: 3, cc_load_policy: 0, playsinline: 1, mute: 1,
          origin: window.location.origin,
          // v8.0.2: join mid-programme. Without this the player was
          // created at 0 and onReady marked it loaded, so the live
          // offset was never applied — the TV restarted every show.
          start: broadcastStartSec({
            payload: stateRef.current, showId: show.id, serverNowMs: serverNowMs(),
          }),
        },
        events: {
          onReady: (e) => {
            playerReadyRef.current = true;
            // Force applyToPlayer to (re)load at the live offset.
            currentVideoRef.current = '';
            applyCaptionsSoon(e.target, captionsRef.current);
            applyToPlayer();
          },
          onStateChange: (e) => {
            applyCaptionsSoon(e.target, captionsRef.current);
            // Auto-next: ask the server for the next show; if that fails,
            // loop the current one like a broadcast channel.
            if (e.data === window.YT.PlayerState.ENDED && stateRef.current?.playback?.playing) {
              if (broadcastModeOf(stateRef.current) === MODE_LIVE) {
                // Broadcast rolls on per the guide — refetch ON NOW.
                const tvId = tvIdRef.current;
                if (tvId) api(`/api/tvs/${tvId}/now`).then(setState).catch(() => {});
                return;
              }
              getSocket().emit('remote:command',
                { tvId: tvIdRef.current, command: { type: 'nextShow' } },
                (ack) => {
                  if (ack && !ack.ok) {
                    try { playerRef.current.seekTo(0); playerRef.current.playVideo(); } catch { /* ignore */ }
                  }
                });
            }
          },
          onPlaybackQualityChange: (e) => {
            const q = QUALITY_REVERSE[e.data] || String(e.data || '');
            if (!q) return;
            setActualQuality(q);
            getSocket().emit('tv:quality', { tvId: tvIdRef.current, quality: q });
          },
          onError: () => showToast('This show could not be played — pick another from your phone remote.'),
        },
      });
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!show, isYouTube, adGateOpen]); // eslint-disable-line

  useEffect(() => {
    const cid = state?.channel?.id || playback?.channelId;
    if (cid && adChannelRef.current && adChannelRef.current !== cid
      && !adsOffUser(user)) setAdDone(false); // pre-roll on channel change
    if (cid) adChannelRef.current = cid;
  }, [state?.channel?.id, playback?.channelId, user]);
  useEffect(() => { applyToPlayer(); }, [state, soundOn, applyToPlayer, adGateOpen]);

  /* Quality that applies: if the player is not actually playing the
     requested quality shortly after a change, reload the same video at
     the current position with suggestedQuality — once per change, so
     there is no reload loop if the player still adapts. */
  useEffect(() => {
    const requested = String(playback?.quality || 'auto');
    if (requested === 'auto' || !show?.youtubeVideoId) return undefined;
    const t = setTimeout(() => {
      const player = playerRef.current;
      if (!player || !playerReadyRef.current) return;
      let actual = '';
      try { actual = QUALITY_REVERSE[player.getPlaybackQuality?.()] || ''; } catch { /* ignore */ }
      if (actual) setActualQuality(actual);
      const key = `${show.youtubeVideoId}|${requested}`;
      if (!actual || actual === requested || qualityReloadRef.current === key) return;
      qualityReloadRef.current = key;
      try {
        const at = Math.max(0, player.getCurrentTime?.() || 0);
        const arg = { videoId: show.youtubeVideoId, startSeconds: at, suggestedQuality: QUALITY_MAP[requested] || 'default' };
        if (stateRef.current?.playback?.playing) player.loadVideoById(arg);
        else player.cueVideoById(arg);
        player.setVolume(stateRef.current?.playback?.volume ?? 50);
        if (stateRef.current?.playback?.muted || !soundRef.current) player.mute(); else player.unMute();
      } catch { /* player busy; quality stays best-effort */ }
    }, 2500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playback?.quality, show?.youtubeVideoId]);

  /* Restart / watch from start: server broadcasts seekTo/restartAt. */
  const restartMark = playback?.restartAt || playback?.seekTo || '';
  useEffect(() => {
    if (!restartMark) return;
    const first = restartSeenRef.current === null;
    if (restartSeenRef.current === restartMark) return;
    restartSeenRef.current = restartMark;
    const fresh = typeof restartMark === 'number'
      ? Date.now() - restartMark < 15000
      : Date.now() - new Date(restartMark).getTime() < 15000;
    if (first && !fresh) return; // stale mark from before this screen opened
    if (videoRef.current && showSourceType(stateRef.current?.shows?.find(
      (x) => x.id === stateRef.current?.playback?.showId) || {}) !== 'youtube') {
      try { videoRef.current.currentTime = 0; videoRef.current.play?.().catch(() => {}); } catch { /* ignore */ }
    } else {
      const player = playerRef.current;
      if (!player || !playerReadyRef.current) return;
      try { player.seekTo(0, true); player.playVideo(); } catch { /* ignore */ }
    }
    wake();
  }, [restartMark, wake]);

  /* Channel banner (OSD) whenever channel/show/volume/quality changes */
  const osdKey = `${playback?.channelId}|${playback?.showId}|${playback?.volume}|${playback?.muted}|${playback?.playing}|${playback?.quality}`;
  useEffect(() => {
    if (!state?.channel) return;
    setOsdOn(true);
    clearTimeout(osdTimer.current);
    osdTimer.current = setTimeout(() => setOsdOn(false), 3200);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [osdKey]);

  /* The ONLY commands the TV screen can send */
  const command = useCallback((cmd) => {
    setSoundOn(true); // any interaction counts as the sound-unlock tap
    wake();
    getSocket().emit('remote:command', { tvId: tvIdRef.current, command: cmd }, (ack) => {
      if (ack && !ack.ok) showToast(ack.error);
    });
  }, [wake, showToast]);

  /* TV remote / keyboard keys */
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'f' || e.key === 'F' || e.key === 'Enter') {
        e.preventDefault();
        toggleFullscreen();
        return;
      }
      if (!fsTriedRef.current && !fsDismissed
        && !document.fullscreenElement && !document.webkitFullscreenElement) {
        fsTriedRef.current = true;
        enterFullscreen();
      }
      if (e.key === 'Escape') {
        // Esc only leaves fullscreen — never previous channel.
        e.preventDefault();
        if (document.fullscreenElement || document.webkitFullscreenElement) {
          (document.exitFullscreen?.() || document.webkitExitFullscreen?.())?.catch?.(() => {});
        }
        wake();
        return;
      }
      const map = {
        ArrowUp: { type: 'channelUp' }, ArrowDown: { type: 'channelDown' },
        ArrowRight: { type: 'volumeUp' }, ArrowLeft: { type: 'volumeDown' },
        Backspace: { type: 'previousChannel' },
        b: { type: 'previousChannel' }, B: { type: 'previousChannel' },
      };
      if (map[e.key]) { e.preventDefault(); command(map[e.key]); }
      else wake();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [command, wake, toggleFullscreen, enterFullscreen, fsDismissed]);

  const sched = state?.schedule || {};
  const nowE = sched.now;
  const nextE = sched.next;
  const liveProg = broadcastProgrammeOf(state);
  const liveMode = broadcastModeOf(state);
  const liveOffset = liveProg ? liveOffsetSec(liveProg, clock.getTime() + skewRef.current) : 0;
  const liveDur = programmeDurationSec(liveProg);
  const liveProgress = liveDur > 0 ? Math.min(1, liveOffset / liveDur) : 0;
  const accent = ACCENTS.includes(state?.ownerTheme?.accent) ? state.ownerTheme.accent : undefined;

  return (
    <main ref={rootRef} data-accent={accent}
      className={`tv ${cursorHidden ? 'cursor-hidden' : ''} ${isFullscreen ? 'is-fullscreen' : ''}`}
      onMouseMove={wake} onTouchStart={wake} onPointerDownCapture={firstInteraction}>
      {show && showPoster(show) && playback?.playing && (
        <div className="tv-ambient" aria-hidden="true">
          <img src={showPoster(show)} alt=""
            onError={(e) => { e.currentTarget.style.display = 'none'; }} />
        </div>
      )}
      <div className={`tv-player ${isYouTube ? '' : 'tv-player--hidden'}`}><div ref={mountRef} /></div>
      {!isYouTube && sourceType !== 'embed' && (
        <video ref={videoRef} className="tv-video" playsInline autoPlay muted
          poster={showPoster(show) || undefined}
          onLoadedMetadata={(e) => applyCaptionsToVideo(e.currentTarget, captionsRef.current)}
          onPlay={(e) => applyCaptionsToVideo(e.currentTarget, captionsRef.current)}
          onEnded={() => {
            if (!stateRef.current?.playback?.playing) return;
            if (broadcastModeOf(stateRef.current) === MODE_LIVE) {
              const tvId = tvIdRef.current;
              if (tvId) api(`/api/tvs/${tvId}/now`).then(setState).catch(() => {});
              return;
            }
            getSocket().emit('remote:command',
              { tvId: tvIdRef.current, command: { type: 'nextShow' } },
              (ack) => {
                if (ack && !ack.ok && videoRef.current) {
                  videoRef.current.currentTime = 0;
                  videoRef.current.play?.().catch(() => {});
                }
              });
          }}
          onError={() => showToast('This video could not be played — the host may block playback from other sites (CORS), or the link is offline.')} />
      )}
      {!isYouTube && sourceType === 'embed' && show && adGateOpen && (
        <iframe key={show.id} className="tv-embed embed-shielded" title={show.title} data-telnexa-controls="custom"
          src={showSourceUrl(show)}
          sandbox="allow-scripts allow-same-origin allow-presentation"
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
          referrerPolicy="strict-origin-when-cross-origin" />
      )}

      {/* Click shield: taps can never pause/seek/open the video site.
          A tap only unlocks sound and wakes our controls/screensaver. */}
      <button
        className="tv-shield" aria-label="Wake TV controls"
        onClick={() => { setSoundOn(true); wake(); setOsdOn(v=>!v); clearTimeout(osdTimer.current); osdTimer.current=setTimeout(()=>setOsdOn(false),5000); }}
      />
      {show && <LogoOverlay channel={state?.channel} />}

      {!state && !tvError && (
        <div className="tv-idle" role="status" aria-busy="true">
          <img src="/telnexa-logo.png" alt="Telnexa" style={{ width: 'min(420px,80vw)', borderRadius: 18 }} />
          <h1>Connecting your TV…</h1>
          <p className="tv-idle-sub">Loading channels and pairing code. If this stays here, check your connection and retry.</p>
          <div className="tv-empty-actions">
            <button className="btn btn-primary" onClick={() => window.location.reload()}>Retry</button>
            <button className="btn btn-glass" onClick={() => navigate('/')}>Home</button>
            <button className="btn btn-glass" onClick={() => navigate('/guide')}>Guide</button>
          </div>
        </div>
      )}
      {tvError && !show && (
        <div className="tv-idle" role="alert">
          <img src="/telnexa-logo.png" alt="Telnexa" style={{ width: 'min(420px,80vw)', borderRadius: 18 }} />
          <h1>TV could not connect</h1>
          <p className="tv-idle-sub">{tvError}</p>
          <div className="tv-empty-actions">
            <button className="btn btn-primary" onClick={() => window.location.reload()}>Retry</button>
            <button className="btn btn-glass" onClick={() => navigate('/')}>Home</button>
            <button className="btn btn-glass" onClick={() => navigate('/remote')}>Remote</button>
          </div>
        </div>
      )}
      {state && !show && (
        <div className="tv-idle">
          <div className="tv-idle-glow" aria-hidden="true" />
          <img src="/telnexa-logo.png" alt="Telnexa" style={{ width: "min(420px,80vw)", borderRadius: 18 }} />
          <h1>Telnexa</h1>
          <ScreensaverExtras weather={weather} clock={clock} settings={saverCfg} />
          {saverCfg.showPairing ? (<>
          <p>Pair this TV from your phone</p>
          <div className="pairing">{pairingCode || '······'}</div>
          {qrUrl && (
            <div className="tv-qr">
              <img src={qrUrl} alt={`QR code to pair this TV, code ${pairingCode}`} />
              <span><Icon d={I.qr} size={15} /> Scan to open the remote, already paired</span>
            </div>
          )}
          <p className="tv-idle-sub">Or on your phone: login → Remote → enter this code.<br />Then choose a channel and press play.</p>
          </>) : <p className="tv-idle-sub">Choose a channel from your phone remote and press play.</p>}
          <div className="tv-empty-actions">
            <button className="btn btn-primary" onClick={() => navigate('/guide')}>Open guide</button>
            <button className="btn btn-glass" onClick={() => navigate('/remote')}>Phone remote</button>
            <button className="btn btn-glass" onClick={() => navigate('/')}>Home</button>
          </div>
        </div>
      )}

      {show && playback && !playback.playing && !saverOn && (
        <div className="tv-paused">
          {showPoster(show)
            ? <img className="tv-paused-poster" src={showPoster(show)} alt="" />
            : <span className="tv-paused-icon"><Icon d={I.pause} size={44} /></span>}
          <h2>{chanLabel(state?.channel)}</h2>
          <p>{show.title}{mediaBadge(show) && <span className="se-badge">{mediaBadge(show)}</span>}</p>
          <span className="tv-paused-note">Paused from remote — press play on your phone to continue</span>
        </div>
      )}

      {saverOn && state && !tvError && (
        <div className={`tv-saver saver-style-${saverCfg.photoStyle || 'slideshow'}`} aria-hidden="true">
          {saverCfg.showPhotos && saverImgOk && (
            <img key={saverSeed} className="tv-saver-img" alt=""
              src={`https://picsum.photos/seed/setupbox${saverSeed}/1920/1080`}
              onError={() => setSaverImgOk(false)} />
          )}
          <div className="tv-saver-shade" />
          <div className="tv-saver-content">
            <ScreensaverExtras weather={weather} clock={clock} pairingCode={pairingCode} settings={saverCfg} />
            {state?.channel && (
              <p className="saver-now">
                {chanLabel(state.channel)}
                {nowE && <> · Now: {entryShow(nowE)?.title}</>}
                {nextE && <> · Next: {entryShow(nextE)?.title} {fmtTime(nextE.startsAt)}</>}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Display-only guide overlay, opened/closed from the phone */}
      {playback?.guideOn && state?.channel && (
        <div className="tv-guide" aria-live="polite">
          <div className="tv-guide-head">
            <Logo channel={state.channel} size={56} />
            <div>
              <h2>{chanLabel(state.channel)}</h2>
              <p>TV guide · {fmtClock(clock)}</p>
            </div>
          </div>
          {nowE && (
            <div className="tv-guide-now">
              <span className="epg-tag">NOW</span>
              <strong>{entryShow(nowE)?.title}</strong>
              <span className="epg-time">{fmtRange(nowE)}</span>
              <span className="epg-progress big"><i style={{ width: `${Math.round(progressOf(nowE) * 100)}%` }} /></span>
            </div>
          )}
          {nextE && <p className="tv-guide-line"><span className="epg-tag next">NEXT</span> {entryShow(nextE)?.title} <span className="epg-time">{fmtRange(nextE)}</span></p>}
          {(sched.upcoming || []).slice(0, 5).map((u, i) => (
            <p key={entryShow(u)?.id || i} className="tv-guide-line">
              <span className="epg-time">{fmtTime(u.startsAt)}</span> {entryShow(u)?.title}
            </p>
          ))}
          {!nowE && !nextE && (state.shows || []).slice(0, 6).map((s) => (
            <p key={s.id} className={`tv-guide-line ${s.id === playback.showId ? 'current' : ''}`}>
              {s.scheduleTime && <span className="epg-time">{s.scheduleTime}</span>} {s.title}
            </p>
          ))}
          <p className="tv-guide-note">Guide controlled from phone — press GUIDE on the remote to close.</p>
        </div>
      )}

      {show && playback?.playing && !soundOn && (
        <button className="tv-sound-pill" onClick={() => { setSoundOn(true); wake(); }}>
          <Icon d={I.mute} size={18} /> Tap for sound
        </button>
      )}

      {!isFullscreen && !fsDismissed && state && !tvError && (
        <div className="tv-fullscreen-prompt">
          <button className="tv-fullscreen-prompt-main"
            onClick={() => { fsTriedRef.current = true; setSoundOn(true); wake(); enterFullscreen(); }}>
            <Icon d={I.expand} size={22} />
            <span>
              <strong>Tap for fullscreen</strong>
              <small>Browsers need a tap before a page can go full screen. Press F or Enter any time.</small>
            </span>
          </button>
          <button className="tv-fullscreen-dismiss" aria-label="Dismiss fullscreen prompt"
            onClick={() => setFsDismissed(true)}>
            <Icon d={I.x} size={16} />
          </button>
        </div>
      )}
      {isFullscreen && controlsOn && (
        <p className="tv-fullscreen-hint">Esc / F fullscreen · ↑↓ channel · ←→ volume · B previous channel</p>
      )}

      {!adGateOpen && show && playback?.playing && (
        <AdPlayer placement="preroll" channelId={state?.channel?.id}
          category={state?.channel?.category}
          onDone={() => setAdDone(true)} />
      )}
      {pingFlash && (
        <div className="tv-ping-flash" role="alert">
          <span>📺 Find my TV{pingFlash.from ? ` — ${pingFlash.from}` : ''}</span>
          <strong>{pingFlash.code || pairingCode || ''}</strong>
          <span>Here I am!</span>
        </div>
      )}
      {tvCursor && <div className="tv-cursor-dot" style={{ left: tvCursor.x, top: tvCursor.y }} aria-hidden="true" />}
      {tvSearch && <div className="tv-search-overlay" role="status">🔎 {tvSearch}</div>}
      {toast && <div className="tv-toast" role="status">{toast}</div>}

      {/* Channel banner */}
      <div className={`tv-osd ${osdOn && state?.channel ? 'on' : ''}`} aria-live="polite">
        <Logo channel={state?.channel} size={54} className="tv-osd-logo" />
        <div className="tv-osd-main">
          <strong>{state?.channel ? chanLabel(state.channel) : 'No channel'}</strong>
          <span>
            {nowE ? `Now: ${entryShow(nowE)?.title || show?.title || ''}${mediaBadge(entryShow(nowE)) ? ` ${mediaBadge(entryShow(nowE))}` : ''} ${fmtRange(nowE)}`
              : show ? `${show.title}${mediaBadge(show) ? ` ${mediaBadge(show)}` : ''}` : 'Waiting for a channel…'}
            {nextE ? ` · Next: ${entryShow(nextE)?.title || ''} ${fmtTime(nextE.startsAt)}` : ''}
          </span>
          {liveProg && (
            <span className="tv-osd-live">
              <span className={`tv-live-badge ${liveMode === MODE_LIVE ? '' : 'ondemand'}`}>
                {liveMode === MODE_LIVE ? '● LIVE' : 'ON DEMAND'}
              </span>
              {liveProg.startsAt && liveProg.endsAt ? ` ${fmtTime(liveProg.startsAt)}–${fmtTime(liveProg.endsAt)}` : ''}
              <span className="epg-progress tv-live-progress"><i style={{ width: `${Math.round(liveProgress * 100)}%` }} /></span>
            </span>
          )}
          <span className="tv-osd-quality">
            Requested {qualityLabel(playback?.quality)}
            {actualQuality || playback?.actual_quality
              ? ` · Playing ${qualityLabel(actualQuality || playback.actual_quality)}` : ''}
          </span>
        </div>
        <div className="tv-osd-clock">{fmtClock(clock)}<small>{fmtDate(clock)}</small></div>
        <div className="tv-osd-vol">
          <Icon d={playback?.muted ? I.mute : I.vol} size={18} />
          <div className="vol-bar"><i style={{ width: `${playback?.muted ? 0 : playback?.volume ?? 50}%` }} /></div>
          <span>{volumeLabel(playback)}</span>
        </div>
      </div>

      {/* Minimal on-TV controls: volume, channel, Home — nothing else.
          Previous channel stays on the phone remote (and B key here). */}
      <div className={`tv-controls ${controlsOn ? 'on' : ''}`}>
        <button onClick={() => command({ type: 'volumeDown' })} aria-label="Volume down"><Icon d={I.vol} size={18} />−</button>
        <span className="tv-controls-vol">{volumeLabel(playback)}</span>
        <button onClick={() => command({ type: 'volumeUp' })} aria-label="Volume up"><Icon d={I.vol} size={18} />+</button>
        <i className="tv-controls-sep" />
        <button onClick={() => { setOsdOn(v=>!v); clearTimeout(osdTimer.current); osdTimer.current=setTimeout(()=>setOsdOn(false),5000); }} aria-label="Channel info">ⓘ<span className="tv-ctl-label"> Info</span></button>
        <button onClick={() => command({ type: 'channelDown' })} aria-label="Channel down">CH−</button>
        <button onClick={() => command({ type: 'channelUp' })} aria-label="Channel up">CH+</button>
        <i className="tv-controls-sep" />
        <button onClick={async () => {
          setSoundOn(true); wake();
          if (document.fullscreenElement || document.webkitFullscreenElement) {
            try { await (document.exitFullscreen?.() || document.webkitExitFullscreen?.()); } catch { /* ignore */ }
          }
          navigate('/');
        }} aria-label="Go to Telnexa home">⌂<span className="tv-ctl-label"> Home</span></button>
        <i className="tv-controls-sep" />
        <button className="tv-fullscreen-btn" onClick={toggleFullscreen}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          aria-pressed={isFullscreen}>
          <Icon d={isFullscreen ? I.shrink : I.expand} size={18} /><span className="tv-ctl-label"> {isFullscreen ? 'Exit' : 'Fullscreen'}</span>
        </button>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ */
/* Phone remote — looks and feels like a real physical remote.         */
/* Also hosts guest mode, QR pairing, voice, owner lock/guest tools.   */
/* /tv: television = locked player; phone = personal landscape player
   (MobileTv) that never hijacks the paired TV's playback. */
function Tv({ isPhone, user }) {
  if (isPhone) return <MobileTv user={user} />;
  return <TvScreen user={user} />;
}

/* ------------------------------------------------------------------ */
/* Press-and-hold repeat (volume/channel rockers): one step on press,
   then smooth repeats — each step is still an exact 5% volume step. */
function HoldButton({ onStep, children, ...props }) {
  const timers = useRef([]);
  const stop = () => { timers.current.forEach(clearTimeout); timers.current.forEach(clearInterval); timers.current = []; };
  const start = (e) => {
    e.preventDefault();
    onStep();
    timers.current.push(setTimeout(() => {
      timers.current.push(setInterval(onStep, 140));
    }, 420));
  };
  useEffect(() => stop, []);
  return (
    <button type="button" {...props}
      onPointerDown={start} onPointerUp={stop} onPointerLeave={stop}
      onPointerCancel={stop} onContextMenu={(e) => e.preventDefault()}>
      {children}
    </button>
  );
}

function Remote({ user, theme, onTheme }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [tvs, setTvs] = useState([]);
  const [tvId, setTvId] = useState(localStorage.getItem('stb_remote_tv') || '');
  const [channels, setChannels] = useState([]);
  const [now, setNow] = useState(null);
  const [pairingCode, setPairingCode] = useState('');
  const [guideOn, setGuideOn] = useState(false);
  const [epg, setEpg] = useState([]);
  const [minutes, setMinutes] = useState(15);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [buffer, setBuffer] = useState('');
  const bufferTimer = useRef(null);
  const [guestToken, setGuestTokenState] = useState(getGuestToken());
  const [guestName, setGuestName] = useState(localStorage.getItem('stb_guest_name') || '');
  const [guestForm, setGuestForm] = useState(() => ({ guestCode: new URLSearchParams(window.location.search).get('guest') || '', pin: '', name: '' }));
  const [authTab, setAuthTab] = useState('login');
  const [guests, setGuests] = useState([]);
  const [guestCreate, setGuestCreate] = useState({ pin: '', hours: 4, name: '' });
  const [createdGuest, setCreatedGuest] = useState(null);
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepLeft, setSleepLeft] = useState(0);
  const [numpadOpen, setNumpadOpen] = useState(false); // collapsed: main controls fit one phone screen
  const pairHandled = useRef(false);
  // v10 exact volume: optimistic local state so the % never jumps back
  // from a stale socket echo while stepping/dragging.
  const [volOverride, setVolOverride] = useState(null);
  const volOverrideTimer = useRef(null);
  const volSendTimer = useRef(null);

  const isGuest = !user && !!guestToken;
  const pb = now?.playback;
  const volState = volOverride || normalizeVolumeState(pb || {});
  const remoteClock = useClock();
  const remoteProg = broadcastProgrammeOf(now);
  const remoteMode = broadcastModeOf(now);
  const remoteSkew = serverSkewMs(now?.serverNow, remoteClock.getTime());
  const remoteOffset = remoteProg
    ? liveOffsetSec(remoteProg, remoteClock.getTime() + remoteSkew) : 0;
  const remoteDur = programmeDurationSec(remoteProg);
  const fmtDur = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
  const nowShow = now?.shows?.find((s) => s.id === pb?.showId) || entryShow(now?.schedule?.now);
  const isOwner = !!user && !!now?.tv && now.tv.ownerId === user.id;
  const locked = !!now?.tv?.remoteLocked;

  const refresh = useCallback(async () => {
    if (user) {
      const [t, c] = await Promise.all([api('/api/tvs'), api('/api/channels')]);
      setTvs(t.tvs); setChannels(c.channels);
      setTvId((cur) => (cur && cur !== localStorage.getItem('stb_guest_tv') ? cur : t.tvs[0]?.id || cur || ''));
    } else if (getGuestToken()) {
      const d = await api('/api/guest/channels');
      setChannels(d.channels || []);
      if (d.tv) { setTvId(d.tv.id); localStorage.setItem('stb_guest_tv', d.tv.id); }
      if (d.now) setNow(d.now);
    }
  }, [user]);

  useEffect(() => {
    if (user || guestToken) refresh().catch((e) => setError(e.message));
  }, [user, guestToken, refresh]);

  useEffect(() => {
    if (!tvId || (!user && !guestToken)) return;
    if (user) localStorage.setItem('stb_remote_tv', tvId);
    if (user) api(`/api/tvs/${tvId}/playback`).then(setNow).catch(() => {});
    const socket = getSocket();
    socket.emit('tv:join', tvId);
    const onPlayback = (p) => {
      if (p?.tv?.id !== tvId) return;
      setNow(p);
      setVolOverride((cur) => {
        if (!cur) return cur;
        const srv = normalizeVolumeState(p.playback || {});
        return srv.volume === cur.volume && srv.muted === cur.muted ? null : cur;
      });
    };
    socket.on('playback:change', onPlayback);
    return () => socket.off('playback:change', onPlayback);
  }, [tvId, user, guestToken]);

  const command = useCallback((cmd, onDone) => {
    setError('');
    navigator.vibrate?.(12);
    if (!tvId) { setError('Pair a TV first — enter the code shown on the TV screen.'); onDone?.(false); return; }
    getSocket().emit('remote:command', { tvId, command: cmd }, (ack) => {
      if (ack && !ack.ok) { setError(ack.error); onDone?.(false, ack.error); }
      else onDone?.(true);
    });
  }, [tvId]);

  const volumeCommand = useCallback((cmd) => {
    setVolOverride((cur) => {
      const next = applyVolumeCommand(cur || normalizeVolumeState(pb || {}), cmd);
      clearTimeout(volOverrideTimer.current);
      volOverrideTimer.current = setTimeout(() => setVolOverride(null), 2500);
      return next;
    });
    command(cmd);
  }, [command, pb]); // eslint-disable-line
  const volumeSlider = (value) => {
    const next = applyVolumeCommand(volState, { type: 'volume', volume: Number(value) });
    setVolOverride(next);
    clearTimeout(volOverrideTimer.current);
    volOverrideTimer.current = setTimeout(() => setVolOverride(null), 2500);
    clearTimeout(volSendTimer.current);
    volSendTimer.current = setTimeout(() => command({ type: 'volume', volume: next.volume }), 120);
  };

  /* Sleep timer: pause the TV after N minutes (phone must stay open). */
  useEffect(() => {
    if (!sleepMinutes) { setSleepLeft(0); return undefined; }
    const endsAt = Date.now() + sleepMinutes * 60000;
    setSleepLeft(sleepMinutes * 60);
    const timer = setInterval(() => {
      const left = Math.max(0, Math.round((endsAt - Date.now()) / 1000));
      setSleepLeft(left);
      if (left <= 0) {
        clearInterval(timer);
        if (pb?.playing) command({ type: 'togglePlay' });
        setSleepMinutes(0);
        setNotice('Sleep timer: TV paused. Good night.');
        haptic(40);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [sleepMinutes]); // eslint-disable-line react-hooks/exhaustive-deps

  const claimPair = useCallback(async (code) => {
    const d = await api('/api/tvs/claim', { method: 'POST', body: { pairingCode: code } });
    setTvId(d.tv.id);
    localStorage.setItem('stb_remote_tv', d.tv.id);
    setPairingCode('');
    await refresh();
    setNotice(`Paired with ${d.tv.name || 'your TV'}.`);
  }, [refresh]);

  /* QR pairing: ?pair=CODE, or a code stashed before login */
  useEffect(() => {
    if (pairHandled.current) return;
    const fromUrl = params.get('pair');
    const pending = sessionStorage.getItem('stb_pending_pair');
    const code = fromUrl || pending;
    if (!code) return;
    setPairingCode(code.toUpperCase());
    if (!user) {
      sessionStorage.setItem('stb_pending_pair', code.toUpperCase());
      setAuthTab('login');
      return;
    }
    pairHandled.current = true;
    sessionStorage.removeItem('stb_pending_pair');
    claimPair(code.toUpperCase()).catch((e) => setError(e.message));
  }, [params, user, claimPair]);

  /* EPG panel data: full guide for users, channel list + now for guests */
  const loadEpg = useCallback(() => {
    if (user) api('/api/epg').then((d) => setEpg(d.channels || [])).catch(() => {});
  }, [user]);
  useEffect(() => { if (guideOn) loadEpg(); }, [guideOn, loadEpg]);
  useEffect(() => { if (guideOn && user) loadEpg(); }, [pb?.updatedAt]); // eslint-disable-line
  const guestEpg = channels.map((c) => (now?.channel?.id === c.id
    ? { ...c, shows: now.shows || c.shows, schedule: now.schedule }
    : c));

  const toggleGuide = () => {
    const next = !guideOn;
    setGuideOn(next);
    if (tvId) command({ type: next ? 'showGuide' : 'hideGuide' });
  };

  /* Multi-digit channel entry: buffer, 1.4s timeout, then jump */
  const pressDigit = (n) => {
    const next = (buffer + String(n)).slice(-4);
    setBuffer(next);
    navigator.vibrate?.(12);
    clearTimeout(bufferTimer.current);
    bufferTimer.current = setTimeout(() => {
      setBuffer('');
      command({ type: 'selectChannelNumber', channelNumber: Number(next) });
    }, 1400);
  };
  const pressBack = () => {
    if (buffer) {
      const next = buffer.slice(0, -1);
      setBuffer(next);
      clearTimeout(bufferTimer.current);
      if (next) {
        bufferTimer.current = setTimeout(() => {
          setBuffer('');
          command({ type: 'selectChannelNumber', channelNumber: Number(next) });
        }, 1400);
      }
    } else command({ type: 'previousChannel' });
  };

  /* Voice assistant (v7): natural EN + Hinglish, controls this TV. */
  useEffect(() => { if (user) loadEpg(); }, [user, loadEpg]);
  const voiceDeps = {
    channels: epg.length ? epg : channels,
    command,
    hasTv: !!tvId,
    navigate,
    user,
    setSleep: setSleepMinutes,
    toggleGuide: () => { if (!guideOn) toggleGuide(); },
  };

  /* Owner tools: lock + guest access */
  useEffect(() => {
    if (isOwner && tvId) {
      api(`/api/tvs/${tvId}/guests`).then((d) => setGuests(d.guests || [])).catch(() => {});
    }
  }, [isOwner, tvId, createdGuest]);

  if (!user && !guestToken) {
    const claimGuest = async (e) => {
      e.preventDefault(); setError('');
      try {
        const d = await api('/api/guest/claim', { method: 'POST', body: guestForm, token: '' });
        setGuestToken(d.token);
        localStorage.setItem('stb_guest_tv', d.tv.id);
        localStorage.setItem('stb_guest_name', guestForm.name || '');
        setGuestName(guestForm.name || '');
        setGuestTokenState(d.token);
        setTvId(d.tv.id);
        setChannels(d.channels || []);
        resetSocket();
        setNotice('Guest remote connected.');
      } catch (err) { setError(err.message); }
    };
    return (
      <main className="page narrow center page-in">
        <div className="auth-wrap">
        <PosterCollage posters={DEMO_POSTERS} className="poster-collage--auth" />
        <div className="auth-card login-gate">
          <span className="logo-mark big"><Icon d={I.remote} size={26} /></span>
          <h1>Your remote is waiting</h1>
          <ul className="gate-points"><li>Voice control</li><li>Guest remotes</li><li>QR pairing</li></ul>
          <div className="tabs" role="tablist" aria-label="Remote access">
            <button role="tab" aria-selected={authTab === 'login'} className={authTab === 'login' ? 'on' : ''}
              onClick={() => setAuthTab('login')}>Login</button>
            <button role="tab" aria-selected={authTab === 'guest'} className={authTab === 'guest' ? 'on' : ''}
              onClick={() => setAuthTab('guest')}>Guest remote</button>
          </div>
          {error && <p className="error" role="alert">{error}</p>}
          {authTab === 'login' ? <>
            <p className="muted">
              Login on this phone to control your TV.
              {pairingCode && <> Your TV code <strong>{pairingCode}</strong> is saved — it will pair automatically after login.</>}
            </p>
            <Link className="btn btn-primary btn-lg full" to="/login">Login</Link>
          </> : (
            <form className="form" onSubmit={claimGuest}>
              <p className="muted">Got a guest code and PIN from the TV owner? Use the remote without an account.</p>
              <label>Guest code<input required placeholder="Guest code" value={guestForm.guestCode}
                onChange={(e) => setGuestForm({ ...guestForm, guestCode: e.target.value.toUpperCase() })} /></label>
              <label>PIN<input required inputMode="numeric" placeholder="PIN" value={guestForm.pin}
                onChange={(e) => setGuestForm({ ...guestForm, pin: e.target.value })} /></label>
              <label>Your name<input placeholder="e.g. Sam" value={guestForm.name}
                onChange={(e) => setGuestForm({ ...guestForm, name: e.target.value })} /></label>
              <button className="btn btn-primary btn-lg full">Connect guest remote</button>
            </form>
          )}
        </div>
        </div>
      </main>
    );
  }

  const exitGuest = () => {
    setGuestToken('');
    localStorage.removeItem('stb_guest_tv');
    localStorage.removeItem('stb_guest_name');
    setGuestTokenState('');
    setChannels([]); setNow(null); setTvId('');
    resetSocket();
  };
  const lastActor = now?.lastActor
    || (pb?.lastActorName ? { name: pb.lastActorName, action: pb.lastAction } : null);

  const remotePosters = (now?.shows || []).map((sh) => sh.youtubeVideoId).filter(Boolean);

  return (
    <main className="page remote-page page-in">
      {error && <p className="error banner" role="alert">{error}</p>}
      {notice && <p className="notice banner" role="status">{notice}</p>}
      {locked && !isOwner && (
        <p className="error banner" role="alert"><Icon d={I.lock} size={15} /> This remote is locked by the TV owner — commands may be rejected until they unlock it.</p>
      )}
      {user && !tvId && (
        <p className="notice banner" role="status">No TV paired yet — enter the code shown on your TV in <a className="inline-link" href="#remote-settings">Pairing &amp; settings</a> below.</p>
      )}

      {/* -------- the remote -------- */}
      <div className="remote-body" role="group" aria-label="TV remote">
        <div className="remote-zone remote-zone--display">
          <span className="remote-zone-label">Display</span>
          {remotePosters.length > 0 && (
            <PosterCollage posters={remotePosters} className="poster-collage--remote" />
          )}
          <div className="remote-display">
            <span className="remote-display-dot" />
            {now?.channel && <Logo channel={now.channel} size={34} />}
            <div>
              <strong>{buffer ? `CH ${buffer}…` : now?.channel ? chanLabel(now.channel) : 'No channel selected'}
                {now?.channel && isViewOnly(now.channel) && <span className="viewonly-badge">View only</span>}
              </strong>
              <span>{buffer ? 'Back deletes a digit'
                : nowShow ? `${nowShow.title}${mediaBadge(nowShow) ? ` · ${mediaBadge(nowShow)}` : ''}`
                : 'Pick a channel from the guide'}</span>
              {remoteProg && (
                <span className="remote-live">
                  <span className={`tv-live-badge ${remoteMode === MODE_LIVE ? '' : 'ondemand'}`}>
                    {remoteMode === MODE_LIVE ? '● LIVE' : 'ON DEMAND'}
                  </span>
                  {remoteProg.startsAt && remoteProg.endsAt
                    ? ` ${fmtTime(remoteProg.startsAt)}–${fmtTime(remoteProg.endsAt)}` : ''}
                  {remoteDur > 0 ? ` · ${fmtDur(remoteOffset)} / ${fmtDur(remoteDur)}` : ''}
                  <span className="epg-progress tv-live-progress">
                    <i style={{ width: `${remoteDur > 0 ? Math.round(Math.min(1, remoteOffset / remoteDur) * 100) : 0}%` }} />
                  </span>
                </span>
              )}
              {lastActor && <span className="remote-last">Last: {lastActor.name} {lastActor.action}</span>}
            </div>
            <div className="remote-display-meta">
              <span>{pb?.playing ? 'Playing' : 'Paused'}</span>
              <span>Vol {volumeLabel(volState)}</span>
              <span>{qualityLabel(pb?.quality)}{pb?.actual_quality ? ` → ${qualityLabel(pb.actual_quality)}` : ''}</span>
            </div>
          </div>
          {buffer && <div className="entry-display" aria-live="polite">{buffer}</div>}
          <div className="remote-row remote-row-top">
            <span className="remote-brand">TELNEXA</span>
          </div>
        </div>

        <div className="remote-zone remote-zone--channel-volume">
          <span className="remote-zone-label">Channel &amp; volume</span>
          <div className="remote-middle">
            <div className="rocker" aria-label="Volume">
              <HoldButton onStep={() => volumeCommand({ type: 'volumeUp' })} aria-label="Volume up">+</HoldButton>
              <span>VOL {volumeLabel(volState)}</span>
              <HoldButton onStep={() => volumeCommand({ type: 'volumeDown' })} aria-label="Volume down">−</HoldButton>
            </div>

            <div className="dpad" aria-label="Navigation pad">
              <button className="dpad-btn dpad-up" onClick={() => command({ type: 'channelUp' })} aria-label="Channel up"><Icon d={I.chevU} /></button>
              <HoldButton className="dpad-btn dpad-left" onStep={() => volumeCommand({ type: 'volumeDown' })} aria-label="Volume down"><Icon d={I.chevL} /></HoldButton>
              <button className="dpad-ok" onClick={() => command({ type: 'togglePlay' })} aria-label="Play or pause">
                {pb?.playing ? <Icon d={I.pause} size={22} /> : <Icon d={I.play} size={22} />}
                <small>{pb?.playing ? 'PAUSE' : 'PLAY'}</small>
              </button>
              <HoldButton className="dpad-btn dpad-right" onStep={() => volumeCommand({ type: 'volumeUp' })} aria-label="Volume up"><Icon d={I.chevR} /></HoldButton>
              <button className="dpad-btn dpad-down" onClick={() => command({ type: 'channelDown' })} aria-label="Channel down"><Icon d={I.chevD} /></button>
            </div>

            <div className="rocker" aria-label="Channel">
              <HoldButton onStep={() => command({ type: 'channelUp' })} aria-label="Channel up">+</HoldButton>
              <span>CH</span>
              <HoldButton onStep={() => command({ type: 'channelDown' })} aria-label="Channel down">−</HoldButton>
            </div>
          </div>
          <label className="remote-vol-slider">
            <span>Volume <strong>{volumeLabel(volState)}</strong></span>
            <input type="range" min="0" max="100" step="1"
              value={volState.muted ? 0 : volState.volume}
              aria-label="TV volume percent"
              onChange={(e) => volumeSlider(e.target.value)} />
          </label>
        </div>

        <div className="remote-zone remote-zone--playback">
          <span className="remote-zone-label">Playback</span>
          <div className="remote-row">
            <button className="rbtn" onClick={() => command({ type: 'previousShow' })} aria-label="Previous show"><Icon d={I.prev} size={19} /><small>SHOW</small></button>
            <button className="rbtn rbtn-wide" onClick={() => command({ type: 'togglePlay' })}>
              {pb?.playing ? <Icon d={I.pause} size={19} /> : <Icon d={I.play} size={19} />}
              <small>{pb?.playing ? 'PAUSE' : 'PLAY'}</small>
            </button>
            <button className="rbtn" onClick={() => command({ type: 'nextShow' })} aria-label="Next show"><Icon d={I.next} size={19} /><small>SHOW</small></button>
            <button className="rbtn rbtn-restart" onClick={() => command({ type: 'restartShow' })}
              aria-label="Watch from start"><Icon d={I.restart} size={19} /><small>↺ START</small></button>
            <button className="rbtn rbtn-power" onClick={() => volumeCommand({ type: 'toggleMute' })} aria-label="Mute / unmute">
              <Icon d={pb?.muted ? I.mute : I.power} size={19} /><small>MUTE</small>
            </button>
          </div>
        </div>

        <div className="remote-zone remote-zone--more">
          <span className="remote-zone-label">More</span>
          <div className="remote-row">
            <button className="rbtn" onClick={toggleGuide} aria-expanded={guideOn}><Icon d={I.guide} size={19} /><small>GUIDE</small></button>
            <button className="rbtn" onClick={() => command({ type: 'previousChannel' })}><Icon d={I.back} size={19} /><small>BACK</small></button>
            <button className="rbtn" onClick={() => setNotice(now?.channel?`ⓘ ${chanLabel(now.channel)} — Now: ${nowShow?.title||'—'} · Next: ${entryShow(now?.schedule?.next)?.title||'—'}`:'No channel selected')}><Icon d={I.guide} size={19} /><small>INFO</small></button>
            <button className="rbtn" onClick={() => navigate('/')}><Icon d={I.home} size={19} /><small>HOME</small></button>
            <button className="rbtn" onClick={() => navigate(user?.isUploader ? '/studio' : '/store')} aria-label={user?.isUploader ? 'Channel studio' : 'Channel store'}>
              <Icon d={user?.isUploader ? I.sliders : I.store} size={19} /><small>{user?.isUploader ? 'STUDIO' : 'STORE'}</small>
            </button>
          </div>
          <div className="sleep-row">
            <span><Icon d={I.moon} size={16} /> Sleep timer{sleepLeft ? ` · ${Math.ceil(sleepLeft / 60)} min left` : ''}</span>
            <span className="sleep-chips">
              {[0, 15, 30, 45, 60].map((m) => (
                <button key={m} type="button" className={sleepMinutes === m ? 'on' : ''}
                  aria-pressed={sleepMinutes === m}
                  onClick={() => { setSleepMinutes(m); haptic(14); }}>
                  {m === 0 ? 'Off' : `${m}m`}
                </button>
              ))}
            </span>
          </div>
          <VoiceAssistantPanel deps={voiceDeps} compact />
          <p className="quality-status" role="status">
            {nowShow && !['youtube', 'hls'].includes(showSourceType(nowShow))
              ? 'Quality: source quality (N/A for this type of video)'
              : `Requested ${qualityLabel(pb?.quality)} · Playing ${pb?.actual_quality ? qualityLabel(pb.actual_quality) : '—'}`}
          </p>
          <div className="quality-ctl" role="group" aria-label="Video quality">
            {['auto', '360', '480', '720', '1080'].map((q) => (
              <button key={q} className={(pb?.quality || 'auto') === q ? 'on' : ''}
                aria-pressed={(pb?.quality || 'auto') === q}
                title="Ask the TV to play at this quality"
                onClick={() => command({ type: 'setQuality', quality: q })}>
                {q === 'auto' ? 'Auto' : `${q}p`}
              </button>
            ))}
          </div>
        </div>

        <div className="remote-zone remote-zone--numpad">
          <button type="button" className="numpad-toggle" aria-expanded={numpadOpen}
            onClick={() => setNumpadOpen(!numpadOpen)}>
            <span className="remote-zone-label">Number pad</span>
            {buffer && <span className="entry-display entry-display--inline" aria-live="polite">{buffer}</span>}
            <Icon d={numpadOpen ? I.chevU : I.chevD} size={18} />
          </button>
          {numpadOpen && (
            <>
              <div className="numpad" aria-label="Channel number pad">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                  <button key={n} onClick={() => pressDigit(n)} aria-label={`Digit ${n}`}>{n}</button>
                ))}
                <button onClick={() => volumeCommand({ type: 'toggleMute' })} aria-label="Mute"><Icon d={pb?.muted ? I.mute : I.vol} size={18} /></button>
                <button onClick={() => pressDigit(0)} aria-label="Digit 0">0</button>
                <button onClick={pressBack} aria-label={buffer ? 'Delete last digit' : 'Previous channel'}><Icon d={I.back} size={18} /></button>
              </div>
              <p className="quality-note">Type a channel number, e.g. 102 — it jumps after a short pause.</p>
            </>
          )}
        </div>
      </div>

      {/* -------- EPG guide panel -------- */}
      {guideOn && (
        <section className="guide page-in">
          <div className="guide-panel-head">
            <h2>TV guide</h2>
            {user && <ReminderMinutes minutes={minutes} setMinutes={setMinutes} />}
          </div>
          <EpgRows
            channels={user ? (epg.length ? epg : channels) : guestEpg}
            activeChannelId={pb?.channelId}
            minutes={minutes}
            onSelect={(c) => command({ type: 'selectChannel', channelId: c.id })}
            onRemind={user ? (s, c) => createReminder(s, c, minutes, setNotice, setError) : undefined}
          />
          {now?.shows?.length > 0 && <>
            <h3>Shows on {now.channel?.name}</h3>
            <div className="guide-list stagger">
              {now.shows.map((s) => (
                <button key={s.id} className={`guide-item ${pb?.showId === s.id ? 'active' : ''}`}
                  onClick={() => command({ type: 'selectShow', showId: s.id })}>
                  <span className="guide-num"><Icon d={I.play} size={14} /></span>
                  <span className="guide-name">{s.title}
                    {(s.scheduleTime || s.durationSec) && (
                      <small>{s.scheduleTime || ''}{s.durationSec ? ` · ${Math.round(s.durationSec / 60)} min` : ''}</small>
                    )}
                  </span>
                  {pb?.showId === s.id && <span className="live-pill">PLAYING</span>}
                </button>
              ))}
            </div>
          </>}
        </section>
      )}

      {/* -------- pairing, guest, lock, theme -------- */}
      <section className="remote-settings" id="remote-settings">
        <div className="section-head">
          <p className="eyebrow"><Icon d={I.sliders} size={14} /> Remote</p>
          <h2>Pairing &amp; settings</h2>
        </div>
      {isGuest && (
        <section className="pair-panel">
          <p className="muted" style={{ margin: 0 }}>
            Guest remote{guestName ? ` for ${guestName}` : ''} — you can control this TV and
            browse its channels, but not edit channels or settings. Access expires at the
            time the owner set.
          </p>
          <button className="btn btn-glass btn-sm" onClick={exitGuest}>Exit guest mode</button>
        </section>
      )}

      {user && (
        <section className="pair-panel">
          <form onSubmit={(e) => { e.preventDefault(); setError(''); claimPair(pairingCode).catch((err) => setError(err.message)); }} className="row">
            <input aria-label="TV pairing code" placeholder="TV pairing code (shown on TV)" value={pairingCode}
              onChange={(e) => setPairingCode(e.target.value.toUpperCase())} />
            <button className="btn btn-primary">Pair TV</button>
          </form>
          {tvs.length > 0 && (
            <select aria-label="Choose TV" value={tvId} onChange={(e) => setTvId(e.target.value)}>
              {tvs.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.pairingCode})</option>)}
            </select>
          )}
          {isOwner && tvId && (
            <div className="owner-tools">
              <div className="row owner-row">
                <span className="guide-name">
                  <span><Icon d={locked ? I.lock : I.unlock} size={15} /> Remote lock</span>
                  <small>{locked ? 'Only you can control this TV right now.' : 'Anyone paired or with guest access can control this TV.'}</small>
                </span>
                <button className="btn btn-glass btn-sm" onClick={async () => {
                  try {
                    const d = await api(`/api/tvs/${tvId}/lock`, { method: 'POST', body: { locked: !locked } });
                    setNow((n) => (n ? { ...n, tv: d.tv } : n));
                    setNotice(d.tv.remoteLocked ? 'Remote locked — only you can control this TV.' : 'Remote unlocked.');
                  } catch (err) { setError(err.message); }
                }}>{locked ? 'Unlock remote' : 'Lock remote'}</button>
              </div>
              <form className="form inset" onSubmit={async (e) => {
                e.preventDefault(); setError('');
                try {
                  const d = await api(`/api/tvs/${tvId}/guest`, {
                    method: 'POST',
                    body: { pin: guestCreate.pin, hours: Number(guestCreate.hours), name: guestCreate.name },
                  });
                  setCreatedGuest({ ...d.guest, pin: d.pin ?? guestCreate.pin });
                  setGuestCreate({ pin: '', hours: 4, name: '' });
                } catch (err) { setError(err.message); }
              }}>
                <h3>Guest access</h3>
                <p className="muted small">Create a temporary guest code so a visitor can use this TV's remote without an account.</p>
                <div className="form-grid">
                  <label>PIN<input required inputMode="numeric" placeholder="e.g. 1234" value={guestCreate.pin}
                    onChange={(e) => setGuestCreate({ ...guestCreate, pin: e.target.value })} /></label>
                  <label>Valid for
                    <select value={guestCreate.hours} onChange={(e) => setGuestCreate({ ...guestCreate, hours: e.target.value })}>
                      <option value={1}>1 hour</option>
                      <option value={4}>4 hours</option>
                      <option value={12}>12 hours</option>
                      <option value={24}>24 hours</option>
                      <option value={72}>3 days</option>
                    </select>
                  </label>
                  <label>Guest name<input placeholder="e.g. Sam" value={guestCreate.name}
                    onChange={(e) => setGuestCreate({ ...guestCreate, name: e.target.value })} /></label>
                </div>
                <button className="btn btn-glass full">Create guest access</button>
                {createdGuest && (
                  <p className="notice guest-created" role="status">
                    Share this with your guest — code <strong className="code-inline">{createdGuest.guestCode}</strong>,
                    PIN <strong className="code-inline">{createdGuest.pin}</strong>
                    {createdGuest.expiresAt && <>, expires {new Date(createdGuest.expiresAt).toLocaleString('en-GB')}</>}.
                    They open Remote → Guest remote and enter both.
                  </p>
                )}
              </form>
              {guests.length > 0 && (
                <div className="show-list stagger">
                  {guests.map((g) => (
                    <div key={g.id} className="show-row">
                      <span className="guide-name">{g.name || 'Guest'} · <span className="code-inline">{g.guestCode}</span>
                        <small>{g.expiresAt ? `expires ${new Date(g.expiresAt).toLocaleString('en-GB')}` : ''}</small>
                      </span>
                      <button className="btn btn-danger-ghost btn-sm" onClick={async () => {
                        await api(`/api/tvs/${tvId}/guests/${g.id}`, { method: 'DELETE' }).catch((err) => setError(err.message));
                        setGuests((gs) => gs.filter((x) => x.id !== g.id));
                      }}>Revoke</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}
        {user && tvId && (
          <AdvancedRemote user={user} tvId={tvId} tvs={tvs} channels={channels}
            isOwner={isOwner} command={command} setTvId={setTvId}
            setNotice={setNotice} setError={setError} />
        )}
        {theme && onTheme && (
          <div className="pair-panel remote-theme">
            <span className="guide-name">Theme
              <small>{ACCENT_LABELS[theme.accent] || theme.accent} · {theme.mode}</small>
            </span>
            <span className="theme-ctl" role="group" aria-label="Theme">
              <button className="icon-btn" aria-label={theme.mode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                onClick={() => onTheme({ ...theme, mode: theme.mode === 'dark' ? 'light' : 'dark' })}>
                <Icon d={theme.mode === 'dark' ? I.sun : I.moon} size={17} />
              </button>
              {ACCENTS.map((a) => (
                <button key={a} className={`accent-dot accent-${a} ${theme.accent === a ? 'on' : ''}`}
                  aria-label={`${ACCENT_LABELS[a]} accent`} title={ACCENT_LABELS[a]}
                  onClick={() => onTheme({ ...theme, accent: a })} />
              ))}
            </span>
          </div>
        )}
        <p className="quality-note">
          Quality note: the TV asks the player for your chosen quality and reloads
          once at the same position if needed, but the player can still adapt to
          your connection or the video itself — “Playing” above shows what the TV
          reports back.
        </p>
      </section>
    </main>
  );
}

/* ------------------------------------------------------------------ */
/* Studio (admin): channels, shows, scheduling, sharing, import        */
/* ------------------------------------------------------------------ */
const emptyChannelForm = () => ({ name: '', description: '', channelNumber: '', logoUrl: '', isPublic: false, premiumOnly: false, category: 'General', logoOnVideo: false });
function channelPayload(f) {
  return {
    name: f.name,
    description: f.description,
    channelNumber: f.channelNumber === '' || f.channelNumber == null ? null : Number(f.channelNumber),
    logoUrl: f.logoUrl || null,
    isPublic: !!f.isPublic,
    premiumOnly: !!f.premiumOnly,
    category: f.category || 'General',
    // Only the create form sends this; edit uses the Logo on video section.
    ...(f.logoOnVideo ? { logoOverlay: { enabled: true, position: 'top-right', sizePct: 6, opacity: 0.9 } } : {}),
  };
}

const MAX_IMAGE_DATA_URL = 500 * 1024;
const dataUrlKb = (v) => Math.round((String(v || '').length * 3) / 4 / 1024);
/** Image URL + device upload (data URL, max 500KB) with preview.
    Reused for channel logos and profile avatars. */
function ImageField({ label, value, onChange, fallbackName, setError, round }) {
  const [fileInfo, setFileInfo] = useState('');
  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    // v10.2 quota-saver: compress in the browser (max 800px, target
    // <300KB) before upload — stored bytes cost DB storage + egress.
    try {
      const { url, bytes, compressed } = await compressImageFile(file,
        { maxDim: round ? 512 : 800, targetKb: 300 });
      if (url.length > MAX_IMAGE_DATA_URL) {
        setError(new Error(
          `That image is still ${dataUrlKb(url)}KB after compression — please pick a smaller image.`));
        setFileInfo('');
        return;
      }
      setError(null);
      setFileInfo(`${file.name} · ${Math.round(bytes / 1024)}KB${compressed ? ' (compressed)' : ''}`);
      onChange(url);
    } catch {
      setError(new Error('That image could not be read — try another file.'));
    }
  };
  const isData = value?.startsWith('data:') || value?.includes('/api/media/');
  return (
    <>
      <label>{label}
        <span className="logo-field">
          {round
            ? <Avatar user={{ name: fallbackName, avatar_url: value }} size={48} />
            : <Logo channel={{ name: fallbackName, logoUrl: value }} size={44} />}
          <input placeholder="Image URL (optional)" inputMode="url"
            value={isData ? '' : value || ''}
            onChange={(e) => { setFileInfo(''); onChange(e.target.value); }} />
        </span>
        {isData && <small className="muted">Uploaded image · {dataUrlKb(value)}KB saved{fileInfo ? ` · ${fileInfo}` : ''}</small>}
      </label>
      <label>…or upload from this device (auto-compressed, max 300KB saved)
        <input type="file" accept="image/*" onChange={onFile} />
      </label>
      {value && (
        <button type="button" className="link" onClick={() => { setFileInfo(''); onChange(''); }}>
          Remove image
        </button>
      )}
    </>
  );
}
function LogoField({ form, setForm, setError }) {
  // Functional update: the old spread of a stale `form` closure could
  // drop a just-typed logo URL (e.g. after the file reader resolved).
  return (
    <ImageField label="Channel logo" value={form.logoUrl} fallbackName={form.name}
      setError={setError}
      onChange={(v) => setForm((f) => ({ ...f, logoUrl: v }))} />
  );
}

/* Playlist import with preview + reorder (drag, or up/down on touch). */
function PlaylistImport({ selected, onImported }) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [target, setTarget] = useState('new');
  const [videos, setVideos] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const dragIdx = useRef(null);
  const move = (from, to) => {
    if (to < 0 || to >= videos.length || from === to) return;
    const next = [...videos];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    setVideos(next);
  };
  const preview = async (e) => {
    e.preventDefault(); setError(null); setNotice(''); setBusy('preview');
    try {
      const d = await api('/api/channels/import-playlist/preview', { method: 'POST', body: { url } });
      setVideos(d.videos || []);
      if (!d.videos?.length) setNotice('That playlist has no videos we can import.');
    } catch (err) { setError(asErr(err)); } finally { setBusy(''); }
  };
  const doImport = async () => {
    setError(null); setNotice(''); setBusy('import');
    try {
      const body = { url, videos };
      if (name.trim()) body.name = name.trim();
      if (target === 'selected' && selected?.channel?.id) body.channelId = selected.channel.id;
      const d = await api('/api/channels/import-playlist', { method: 'POST', body });
      setVideos(null); setUrl(''); setName(''); setTarget('new');
      setNotice(`Imported ${d.added ?? videos.length} shows into “${d.channel?.name || 'channel'}” in this order.`);
      onImported?.(d);
    } catch (err) { setError(asErr(err)); } finally { setBusy(''); }
  };
  return (
    <div className="form inset playlist-import">
      <h3>Import a YouTube playlist</h3>
      <form className="form" onSubmit={preview}>
        <label>Playlist URL<input required placeholder="https://www.youtube.com/playlist?list=…"
          value={url} onChange={(e) => { setUrl(e.target.value); setVideos(null); }} /></label>
        <button className="btn btn-glass full" disabled={busy === 'preview'}>
          {busy === 'preview' ? 'Loading preview…' : 'Preview playlist'}
        </button>
      </form>
      <GatedNotice error={error} />
      {notice && <p className="notice" role="status">{notice}</p>}
      {videos && videos.length > 0 && (
        <>
          <p className="muted small">
            {videos.length} videos — drag to reorder, use ↑ ↓ on touch, or remove
            any you do not want. They import in exactly this order.
          </p>
          <div className="import-list">
            {videos.map((v, idx) => (
              <div key={`${v.youtube_video_id || v.youtubeVideoId || idx}-${idx}`}
                className="import-row" draggable
                onDragStart={() => { dragIdx.current = idx; }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); move(dragIdx.current, idx); dragIdx.current = null; }}>
                <span className="drag-grip" aria-hidden="true"><Icon d={I.grip} size={16} /></span>
                <span className="guide-num">{idx + 1}</span>
                {(v.thumbnail || v.youtube_video_id) && (
                  <img className="show-thumb" alt="" loading="lazy"
                    src={v.thumbnail || `https://i.ytimg.com/vi/${v.youtube_video_id}/hqdefault.jpg`} />
                )}
                <span className="guide-name">{v.title}
                  <small>{fmtDuration(v.duration_sec ?? v.durationSec)}</small>
                </span>
                <span className="reorder-btns">
                  <button type="button" className="icon-btn" aria-label={`Move ${v.title} up`}
                    disabled={idx === 0} onClick={() => move(idx, idx - 1)}><Icon d={I.chevU} size={15} /></button>
                  <button type="button" className="icon-btn" aria-label={`Move ${v.title} down`}
                    disabled={idx === videos.length - 1} onClick={() => move(idx, idx + 1)}><Icon d={I.chevD} size={15} /></button>
                  <button type="button" className="icon-btn" aria-label={`Remove ${v.title}`}
                    onClick={() => setVideos(videos.filter((_, x) => x !== idx))}><Icon d={I.x} size={15} /></button>
                </span>
              </div>
            ))}
          </div>
          <label>Channel name (optional)<input placeholder="Defaults to the playlist title"
            value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label>Add shows to
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="new">A new channel</option>
              <option value="selected" disabled={!selected}>Selected channel{selected ? ` (${selected.channel.name})` : ' — pick one first'}</option>
            </select>
          </label>
          <button className="btn btn-primary full" disabled={busy === 'import' || !videos.length} onClick={doImport}>
            {busy === 'import' ? 'Importing…' : `Import ${videos.length} shows in this order`}
          </button>
        </>
      )}
      <p className="muted small">Playlist import needs the YouTube API key set on the server — if it is missing you will see a message saying so.</p>
    </div>
  );
}

/* Screensaver settings (Studio) — saved server-side, pushed live to TVs. */
function ScreensaverSettings() {
  const [cfg, setCfg] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  useEffect(() => {
    api('/api/settings/screensaver')
      .then((d) => setCfg(normSaver(d.screensaver || d)))
      .catch((e) => setError(asErr(e)));
  }, []);
  if (!cfg) {
    return (
      <section className="panel screensaver-settings" id="screensaver-settings">
        <h2>Screensaver</h2>
        <GatedNotice error={error} />
        {!error && <SkeletonRows count={2} />}
      </section>
    );
  }
  const set = (patch) => { setCfg({ ...cfg, ...patch }); setNotice(''); };
  const save = async () => {
    setBusy('save'); setError(null); setNotice('');
    try {
      const d = await api('/api/settings/screensaver', { method: 'PATCH', body: cfg });
      setCfg(normSaver(d.screensaver || d || cfg));
      setNotice('Screensaver settings saved — your TV updates live.');
    } catch (err) { setError(asErr(err)); } finally { setBusy(''); }
  };
  const test = async () => {
    setBusy('test'); setError(null); setNotice('');
    try {
      let tvId = localStorage.getItem('stb_remote_tv') || '';
      if (!tvId) {
        const d = await api('/api/tvs').catch(() => ({ tvs: [] }));
        tvId = d.tvs?.[0]?.id || '';
      }
      if (!tvId) { setError(new Error('Pair a TV first (Remote page), then try “Show on TV now”.')); return; }
      await api('/api/settings/screensaver/test', { method: 'POST', body: { tvId } });
      setNotice('Screensaver sent to your TV — tap or press a remote button to wake it.');
    } catch (err) { setError(asErr(err)); } finally { setBusy(''); }
  };
  const toggle = (key, label, hint) => (
    <label className="toggle-row">
      <input type="checkbox" checked={!!cfg[key]} onChange={(e) => set({ [key]: e.target.checked })} />
      <span>{label}{hint && <small>{hint}</small>}</span>
    </label>
  );
  return (
    <section className="panel screensaver-settings" id="screensaver-settings">
      <div className="section-head">
        <p className="eyebrow"><Icon d={I.clock} size={14} /> TV display</p>
        <h2>Screensaver</h2>
        <p className="muted">Shows on the TV when nothing is playing, paused, or idle. Any remote command, tap or key wakes it.</p>
      </div>
      <DeviceUploadForm channels={channels} selected={selected} onAdded={onAdded} />
      <GatedNotice error={error} />
      {notice && <p className="notice banner" role="status">{notice}</p>}
      <div className="form">
        {toggle('enabled', 'Screensaver on', 'Turn off to keep the paused / pairing screen instead.')}
        <div className="form-grid">
          <label>Start after
            <select value={cfg.delayMinutes} disabled={!cfg.enabled}
              onChange={(e) => set({ delayMinutes: Number(e.target.value) })}>
              {[1, 2, 5, 10, 15, 30].map((m) => (
                <option key={m} value={m}>{m} minute{m > 1 ? 's' : ''} idle</option>
              ))}
            </select>
          </label>
          <label>Clock format
            <select value={cfg.clock24 ? '24' : '12'} onChange={(e) => set({ clock24: e.target.value === '24' })}>
              <option value="24">24-hour (21:30)</option>
              <option value="12">12-hour (9:30 pm)</option>
            </select>
          </label>
        </div>
        {toggle('showWeather', 'Show weather')}
        {cfg.showWeather && (
          <label>Weather city
            <input placeholder="e.g. London — leave blank to use the TV’s location"
              value={cfg.city || ''} onChange={(e) => set({ city: e.target.value })} />
          </label>
        )}
        {toggle('showPhotos', 'Show photos')}
        {cfg.showPhotos && (
          <label>Photo style
            <select value={cfg.photoStyle || 'slideshow'} onChange={(e) => set({ photoStyle: e.target.value })}>
              <option value="slideshow">Slideshow (changes every 30s)</option>
              <option value="fade">Slow fade</option>
              <option value="minimal">Minimal (dimmed, clock first)</option>
            </select>
          </label>
        )}
        {toggle('showPairing', 'Show pairing code', 'Lets a new phone pair while the screensaver is on.')}
        <div className="row saver-actions">
          <button className="btn btn-primary" disabled={busy === 'save'} onClick={save}>
            {busy === 'save' ? 'Saving…' : 'Save screensaver settings'}
          </button>
          <button className="btn btn-glass" disabled={busy === 'test'} onClick={test}>
            {busy === 'test' ? 'Sending…' : 'Show on TV now'}
          </button>
        </div>
      </div>
    </section>
  );
}

function ChannelFields({ form, setForm, setError, idPrefix, showLogoOnVideo = false }) {
  return (
    <>
      <label>Channel name<input placeholder="e.g. Morning Shows" required value={form.name}
        onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
      <label>Description<input placeholder="Optional" value={form.description}
        onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
      <label>Channel number
        <input type="number" min="1" max="9999" placeholder="e.g. 102 — type it on the remote to jump here"
          value={form.channelNumber ?? ''} onChange={(e) => setForm({ ...form, channelNumber: e.target.value })} />
      </label>
      <CategorySelect value={form.category}
        onChange={(v) => setForm({ ...form, category: v })} label="Channel category" />
      <LogoField form={form} setForm={setForm} setError={setError} />
      {showLogoOnVideo && (
        <label className="toggle-row">
          <input type="checkbox" checked={!!form.logoOnVideo}
            onChange={(e) => setForm({ ...form, logoOnVideo: e.target.checked })} />
          <span>Logo on every video
            <small>Show this channel's logo on videos like a TV channel bug. Fine-tune position, size, GIF/video logo later in Studio.</small>
          </span>
        </label>
      )}
      <label className="toggle-row">
        <input type="checkbox" checked={!!form.isPublic}
          onChange={(e) => setForm({ ...form, isPublic: e.target.checked })} />
        <span>Public channel
          <small>Listed in the Channel Store so anyone can add it to their line-up as view-only. Private channels are only visible to members and people with the share code.</small>
        </span>
      </label>
      <label className="toggle-row">
        <input type="checkbox" checked={!!form.premiumOnly}
          onChange={(e) => setForm({ ...form, premiumOnly: e.target.checked })} />
        <span>Premium-only channel
          <small>Only Premium users can add/watch this channel. Needs Premium on your account (Profile → Premium).</small>
        </span>
      </label>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Studio: Add from YouTube — search videos & channels, browse a       */
/* channel, add single / multi-selected videos to a Telnexa channel.  */
/* ------------------------------------------------------------------ */
const ytVideoId = (v) => v?.youtube_video_id || v?.videoId || v?.id || '';
const ytChannelId = (c) => c?.youtube_channel_id || c?.channelId || c?.id || '';
const fmtCount = (n) => {
  const num = Number(n);
  if (!Number.isFinite(num)) return n ? String(n) : '';
  return new Intl.NumberFormat('en-GB', { notation: 'compact', maximumFractionDigits: 1 }).format(num);
};
const fmtClockDuration = (sec) => {
  const t = Math.round(Number(sec) || 0);
  if (!t) return '';
  const h = Math.floor(t / 3600); const m = Math.floor((t % 3600) / 60); const x = t % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}`
    : `${m}:${String(x).padStart(2, '0')}`;
};
const looksLikeChannelRef = (q) => /^@[\w.-]+$/.test(q.trim())
  || /youtube\.com\/(@|channel\/|c\/|user\/)/i.test(q);


/* Auto-sync: follow a YouTube channel, new uploads land in a Telnexa
   channel by themselves. Server checks every ~15 minutes, so a new
   upload appears within about 15 minutes of going live on YouTube. */
const fmtWhen = (iso) => {
  if (!iso) return 'not yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'not yet';
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)} hr ago`;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
    + ` ${fmtTime(iso)}`;
};
const followStatusLabel = (f) => (f.status === 'paused' ? 'Paused'
  : f.status === 'error' ? 'Check failed — will retry' : 'Auto-syncing');

function AutoSyncForm({ ytChannel, editable, target, setTargetId, onDone, onCancel, fixedTarget = false }) {
  const [form, setForm] = useState({
    position: 'beginning', includeLatest: 5, skipShorts: true, skipLive: true,
    skipPremieres: true, maxShows: '', notifications: true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const toggle = (key, label, hint) => (
    <label className="toggle-row">
      <input type="checkbox" checked={!!form[key]}
        onChange={(e) => set({ [key]: e.target.checked })} />
      <span>{label}<small>{hint}</small></span>
    </label>
  );
  const submit = async (e) => {
    e.preventDefault();
    if (!target) {
      setError(new Error('Create a channel of your own first — Store channels are view-only.'));
      return;
    }
    setBusy(true); setError(null);
    try {
      const d = await api(`/api/channels/${target.id}/youtube-follows`, {
        method: 'POST',
        body: {
          youtube_channel_id: ytChannelId(ytChannel),
          youtube_title: ytChannel.title || '',
          youtube_thumbnail: ytChannel.thumbnail || '',
          position: form.position,
          includeLatest: Number(form.includeLatest),
          skipShorts: form.skipShorts, skipLive: form.skipLive,
          skipPremieres: form.skipPremieres,
          maxShows: form.maxShows === '' ? null : Number(form.maxShows),
          notifications: form.notifications,
        },
      });
      onDone?.(d, target);
    } catch (err) { setError(asErr(err)); } finally { setBusy(false); }
  };
  return (
    <form className="form inset auto-sync-form page-in" onSubmit={submit}>
      <div className="yt-channel-head">
        {ytChannel.thumbnail
          ? <img className="yt-avatar" src={ytChannel.thumbnail} alt="" />
          : <span className="yt-avatar yt-avatar-fallback">{(ytChannel.title || '?').slice(0, 1)}</span>}
        <div>
          <h3>Auto-sync new uploads</h3>
          <p className="muted small auto-sync-preview-meta">
            {[ytChannel.handle || ytChannel.customUrl,
              ytChannel.subscriberCount != null ? `${fmtCount(ytChannel.subscriberCount)} subscribers` : null,
              ytChannel.videoCount != null ? `${fmtCount(ytChannel.videoCount)} videos` : null,
            ].filter(Boolean).join(' · ')}
          </p>
          <p className="muted small">
            Every new video on <strong>{ytChannel.title}</strong> is added to your
            channel automatically. Telnexa checks about every 15 minutes, so a
            new upload appears within ~15 minutes of going live on YouTube.
          </p>
        </div>
      </div>
      <GatedNotice error={error} />
      <div className="form-grid">
        {!fixedTarget && (<label>Add to channel
          <select aria-label="Auto-sync target channel" value={target?.id || ''}
            disabled={!editable.length} onChange={(e) => setTargetId(e.target.value)}>
            {editable.length === 0 && <option value="">No editable channel</option>}
            {editable.map((c) => (
              <option key={c.id} value={c.id}>
                {c.channelNumber != null ? `${c.channelNumber} · ` : ''}{c.name}
              </option>
            ))}
          </select>
        </label>)}
        <label>New uploads go
          <select aria-label="Auto-sync position" value={form.position}
            onChange={(e) => set({ position: e.target.value })}>
            <option value="end">At the end of the channel</option>
            <option value="beginning">At the beginning (newest first)</option>
          </select>
        </label>
        <label>Also add existing videos now
          <select aria-label="Include latest existing videos" value={form.includeLatest}
            onChange={(e) => set({ includeLatest: e.target.value })}>
            <option value="0">None — only future uploads</option>
            <option value="5">Latest 5</option>
            <option value="10">Latest 10</option>
            <option value="25">Latest 25</option>
          </select>
        </label>
        <label>Keep at most
          <select aria-label="Maximum shows to keep" value={form.maxShows}
            onChange={(e) => set({ maxShows: e.target.value })}>
            <option value="">No limit</option>
            <option value="50">50 shows (oldest auto-added removed)</option>
            <option value="100">100 shows (oldest auto-added removed)</option>
          </select>
        </label>
      </div>
      <div className="auto-sync-toggles">
        {toggle('skipShorts', 'Skip Shorts', 'Videos up to 60 seconds (or tagged #shorts) are not added.')}
        {toggle('skipLive', 'Skip live streams', 'Added later as a normal video once the stream ends.')}
        {toggle('skipPremieres', 'Skip premieres', 'Premiere videos are not added at all.')}
        {toggle('notifications', 'Notify me', 'Toast on TV/phone when a new upload is added.')}
      </div>
      <div className="row auto-sync-actions">
        <button className="btn btn-primary" disabled={busy || !target}>
          {busy ? 'Setting up…' : 'Start auto-sync'}
        </button>
        <button type="button" className="btn btn-glass" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}


const emptyAutoSync = () => ({
  input: '', preview: null, position: 'beginning', includeLatest: 5,
  skipShorts: true, skipLive: true, skipPremieres: true,
  maxShows: '', notifications: true,
});
const autoSyncPayload = (v) => {
  if (!v || !String(v.input || '').trim()) return null;
  return {
    input: String(v.input).trim(),
    position: v.position, includeLatest: Number(v.includeLatest),
    skipShorts: !!v.skipShorts, skipLive: !!v.skipLive,
    skipPremieres: !!v.skipPremieres,
    maxShows: v.maxShows === '' ? null : Number(v.maxShows),
    notifications: !!v.notifications,
  };
};

/** Resolve a typed @handle / link / UC id to a channel preview. */
function useYtResolve() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const resolve = async (input) => {
    const q = String(input || '').trim();
    if (!q) { setError(new Error('Enter a YouTube @handle, channel link or UC… channel id first.')); return null; }
    setBusy(true); setError(null);
    try {
      const d = await api(`/api/youtube/resolve-channel?input=${encodeURIComponent(q)}`);
      const channel = d.channel || d;
      if (!ytChannelId(channel)) throw new Error('Could not find that channel — check the @handle or link.');
      return channel;
    } catch (e) { setError(asErr(e)); return null; } finally { setBusy(false); }
  };
  return { busy, error, setError, resolve };
}

function YtChannelPreview({ channel }) {
  if (!channel) return null;
  const meta = [channel.handle || channel.customUrl,
    channel.subscriberCount != null ? `${fmtCount(channel.subscriberCount)} subscribers` : null,
    channel.videoCount != null ? `${fmtCount(channel.videoCount)} videos` : null,
  ].filter(Boolean).join(' · ');
  return (
    <div className="yt-channel-head auto-sync-preview" role="status">
      {channel.thumbnail
        ? <img className="yt-avatar" src={channel.thumbnail} alt="" />
        : <span className="yt-avatar yt-avatar-fallback">{(channel.title || '?').slice(0, 1)}</span>}
      <div>
        <strong>{channel.title}</strong>
        {meta && <p className="muted small">{meta}</p>}
        <p className="muted small">New uploads from this channel will be added automatically.</p>
      </div>
    </div>
  );
}

/** Direct @handle entry inside a channel's Auto-sync section: type the
    handle, preview, choose options, start — no search tabs needed. */
function DirectAutoSyncAdd({ channel, onChanged }) {
  const [input, setInput] = useState('');
  const [preview, setPreview] = useState(null);
  const { busy, error, setError, resolve } = useYtResolve();
  const find = async () => {
    const found = await resolve(input);
    if (found) setPreview(found);
  };
  return (
    <div className="direct-auto-sync">
      <label>YouTube channel @handle, URL or channel ID
        <span className="direct-auto-sync-row">
          <input placeholder="@MrBeast or youtube.com/@MrBeast" value={input}
            autoCapitalize="none" autoCorrect="off" spellCheck="false"
            onChange={(e) => { setInput(e.target.value); setPreview(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } }} />
          <button type="button" className="btn btn-glass" disabled={busy || !input.trim()} onClick={find}>
            {busy ? 'Finding…' : 'Find channel'}
          </button>
        </span>
      </label>
      <GatedNotice error={error} />
      {preview && (
        <AutoSyncForm ytChannel={preview} editable={[channel]} target={channel}
          setTargetId={() => {}} fixedTarget
          onCancel={() => { setPreview(null); setError(null); }}
          onDone={(d, tgt) => {
            setInput(''); setPreview(null);
            onChanged?.(`Auto-sync on: new uploads from “${preview.title}” will be added to “${tgt.name}” automatically (checked about every ${d.syncMinutes || 15} minutes)${d.addedCount ? ` · ${d.addedCount} existing video${d.addedCount === 1 ? '' : 's'} added now` : ''}.`);
          }} />
      )}
    </div>
  );
}

/** Optional auto-sync block inside the Create Channel form. */
function CreateChannelAutoSync({ value, setValue, channelForm, setChannelForm }) {
  const { busy, error, setError, resolve } = useYtResolve();
  const set = (patch) => setValue((v) => ({ ...v, ...patch }));
  const toggle = (key, label, hint) => (
    <label className="toggle-row">
      <input type="checkbox" checked={!!value[key]}
        onChange={(e) => set({ [key]: e.target.checked })} />
      <span>{label}<small>{hint}</small></span>
    </label>
  );
  const find = async () => {
    const found = await resolve(value.input);
    if (found) set({ preview: found });
  };
  return (
    <fieldset className="create-auto-sync">
      <legend>Auto-sync from YouTube <span className="muted small">(optional)</span></legend>
      <p className="muted small">
        Add a YouTube channel by its @handle and its new uploads will be
        added to this channel automatically (checked about every 15 minutes).
      </p>
      <label>YouTube channel @handle, URL or channel ID
        <span className="direct-auto-sync-row">
          <input placeholder="@MrBeast or youtube.com/@MrBeast" value={value.input}
            autoCapitalize="none" autoCorrect="off" spellCheck="false"
            onChange={(e) => set({ input: e.target.value, preview: null })}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } }} />
          <button type="button" className="btn btn-glass" disabled={busy || !value.input.trim()} onClick={find}>
            {busy ? 'Finding…' : 'Find channel'}
          </button>
        </span>
      </label>
      <GatedNotice error={error} />
      {value.preview && (
        <>
          <YtChannelPreview channel={value.preview} />
          <div className="row auto-sync-quickfill">
            <button type="button" className="btn btn-glass btn-sm"
              onClick={() => setChannelForm({ ...channelForm, name: value.preview.title || channelForm.name })}>
              Use YouTube channel name
            </button>
            {value.preview.thumbnail && (
              <button type="button" className="btn btn-glass btn-sm"
                onClick={() => setChannelForm({ ...channelForm, logoUrl: value.preview.thumbnail })}>
                Use YouTube logo
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm"
              onClick={() => { set({ input: '', preview: null }); setError(null); }}>
              Clear
            </button>
          </div>
          <div className="form-grid">
            <label>New uploads go
              <select aria-label="Auto-sync position" value={value.position}
                onChange={(e) => set({ position: e.target.value })}>
                <option value="end">At the end of the channel</option>
                <option value="beginning">At the beginning (newest first)</option>
              </select>
            </label>
            <label>Also add existing videos now
              <select aria-label="Include latest existing videos" value={value.includeLatest}
                onChange={(e) => set({ includeLatest: e.target.value })}>
                <option value="0">None — only future uploads</option>
                <option value="5">Latest 5</option>
                <option value="10">Latest 10</option>
                <option value="25">Latest 25</option>
              </select>
            </label>
            <label>Keep at most
              <select aria-label="Maximum shows to keep" value={value.maxShows}
                onChange={(e) => set({ maxShows: e.target.value })}>
                <option value="">No limit</option>
                <option value="50">50 shows (oldest auto-added removed)</option>
                <option value="100">100 shows (oldest auto-added removed)</option>
              </select>
            </label>
          </div>
          <div className="auto-sync-toggles">
            {toggle('skipShorts', 'Skip Shorts', 'Videos up to 60 seconds (or tagged #shorts) are not added.')}
            {toggle('skipLive', 'Skip live streams', 'Added later as a normal video once the stream ends.')}
            {toggle('skipPremieres', 'Skip premieres', 'Premiere videos are not added at all.')}
            {toggle('notifications', 'Notify me', 'Toast on TV/phone when a new upload is added.')}
          </div>
        </>
      )}
    </fieldset>
  );
}

function ChannelAutoSync({ channel, onChanged }) {
  const [follows, setFollows] = useState(null);
  const [syncMinutes, setSyncMinutes] = useState(15);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const channelId = channel?.id;
  const load = useCallback(async () => {
    if (!channelId) return;
    const d = await api(`/api/channels/${channelId}/youtube-follows`);
    setFollows(d.follows || []);
    if (d.syncMinutes) setSyncMinutes(d.syncMinutes);
  }, [channelId]);
  useEffect(() => { setFollows(null); load().catch((e) => setError(asErr(e))); }, [load]);
  useEffect(() => {
    if (!channelId) return undefined;
    const socket = getSocket();
    const reload = (payload) => { if (!payload?.channelId || payload.channelId === channelId) load().catch(() => {}); };
    socket.on('youtube-follow:updated', reload);
    return () => socket.off('youtube-follow:updated', reload);
  }, [channelId, load]);
  const act = async (follow, fn, doneMsg) => {
    setBusyId(follow.id); setError(null); setNotice('');
    try {
      const d = await fn();
      await load();
      if (doneMsg) setNotice(typeof doneMsg === 'function' ? doneMsg(d) : doneMsg);
      onChanged?.();
    } catch (e) { setError(asErr(e)); } finally { setBusyId(''); }
  };
  return (
    <div className="auto-sync-section">
      <h3>Auto-sync from YouTube {follows?.length > 0 && <span className="count-pill">{follows.length}</span>}</h3>
      <p className="muted small">
        <b>Multiple sources supported</b> — add as many YouTube channels as you
        like; all of them sync into this one channel, checked about every
        {' '}{syncMinutes} minutes. Default: <b>latest first</b>, with
        <b> Skip Shorts / live / premieres ON</b> (change per source when adding).
        Enter an @handle below for each source.
      </p>
      <DirectAutoSyncAdd channel={channel} onChanged={async (msg) => {
        await load().catch(() => {});
        if (msg) setNotice(msg);
        onChanged?.();
      }} />
      <GatedNotice error={error} />
      {notice && <p className="notice banner" role="status">{notice}</p>}
      {follows === null && <SkeletonRows count={1} />}
      {follows?.length === 0 && <p className="muted small">No YouTube channel is auto-syncing into this channel yet — enter an @handle above to start.</p>}
      <div className="show-list stagger">
        {(follows || []).map((f) => (
          <div key={f.id} className="show-row auto-sync-row">
            {f.youtubeThumbnail || f.youtube_thumbnail
              ? <img className="yt-avatar auto-sync-avatar" src={f.youtubeThumbnail || f.youtube_thumbnail} alt="" loading="lazy" />
              : <span className="yt-avatar auto-sync-avatar yt-avatar-fallback">{(f.youtubeTitle || '?').slice(0, 1)}</span>}
            <span className="guide-name">{f.youtubeTitle || f.youtube_title || 'YouTube channel'}
              <span className={`se-badge auto-sync-status ${f.status}`}>{followStatusLabel(f)}</span>
              <small>
                Last checked {fmtWhen(f.lastCheckedAt || f.last_checked_at)}
                {(f.lastAddedAt || f.last_added_at)
                  ? ` · last added ${fmtWhen(f.lastAddedAt || f.last_added_at)}${f.lastAddedTitle ? `: ${f.lastAddedTitle}` : ''}`
                  : ' · nothing added yet'}
                {` · new uploads at the ${f.position === 'beginning' ? 'beginning' : 'end'}`}
                {f.maxShows ? ` · keep max ${f.maxShows}` : ''}
                {` · ${f.position === 'beginning' ? 'latest first' : 'oldest first'} · skip ${(f.skipShorts ?? f.skip_shorts) !== false ? 'Shorts ' : ''}${(f.skipLive ?? f.skip_live) !== false ? 'live ' : ''}${(f.skipPremieres ?? f.skip_premieres) ? 'premieres' : ''}`}
              </small>
              {f.status === 'error' && (f.lastError || f.last_error)
                && <small className="error">{f.lastError || f.last_error}</small>}
            </span>
            <span className="auto-sync-btns">
              <button className="btn btn-glass btn-sm" disabled={busyId === f.id}
                onClick={() => act(f,
                  () => api(`/api/channels/${channelId}/youtube-follows/${f.id}/sync`, { method: 'POST', body: {} }),
                  (d) => (d.error ? `Check failed: ${d.error}`
                    : d.addedCount ? `Added ${d.addedCount} new upload${d.addedCount === 1 ? '' : 's'}.`
                      : 'Checked — no new uploads.'))}>
                {busyId === f.id ? 'Checking…' : 'Sync now'}
              </button>
              <button className="btn btn-glass btn-sm" disabled={busyId === f.id}
                onClick={() => act(f,
                  () => api(`/api/channels/${channelId}/youtube-follows/${f.id}`,
                    { method: 'PATCH', body: { enabled: !f.enabled } }),
                  f.enabled ? 'Auto-sync paused.' : 'Auto-sync resumed.')}>
                {f.enabled ? 'Pause' : 'Resume'}
              </button>
              <button className="btn btn-danger-ghost btn-sm" disabled={busyId === f.id}
                onClick={async () => {
                  if (!await confirmDialog(`Stop auto-syncing “${f.youtubeTitle}”? Shows already added will stay.`)) return;
                  act(f,
                    () => api(`/api/channels/${channelId}/youtube-follows/${f.id}`, { method: 'DELETE' }),
                    'Auto-sync removed. Shows already added stay in the channel.');
                }}>Remove</button>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function YouTubeSearch({ channels, selected, onAdded }) {
  const [tab, setTab] = useState('video'); // video | channel
  const [query, setQuery] = useState('');
  const [videos, setVideos] = useState(null);
  const [ytChannels, setYtChannels] = useState(null);
  const [nextPage, setNextPage] = useState('');
  const [browse, setBrowse] = useState(null); // {channel, videos, nextPageToken}
  const [browseQuery, setBrowseQuery] = useState('');
  const [checked, setChecked] = useState(() => new Set());
  const [targetId, setTargetId] = useState('');
  const [position, setPosition] = useState('end');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [autoSyncChannel, setAutoSyncChannel] = useState(null);

  const editable = (channels || []).filter((c) => !isViewOnly(c)
    && (c.isOwner || ['owner', 'editor'].includes(c.myRole)));
  const target = editable.find((c) => c.id === targetId)
    || editable.find((c) => c.id === selected?.channel?.id) || editable[0] || null;

  const fail = (e) => {
    const err = asErr(e);
    if (/the YouTube API key|api key|not configured/i.test(err.message)) {
      setError(new Error('YouTube search needs the YouTube API key set on the server — '
        + 'ask the admin to add it, then search again. You can still add shows by pasting a video link.'));
    } else setError(err);
  };
  const toggleChecked = (id) => setChecked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const videoPayload = (v) => ({
    youtube_video_id: ytVideoId(v),
    title: v.title,
    channel_title: v.channel_title || v.channelTitle || '',
    thumbnail: v.thumbnail || `https://i.ytimg.com/vi/${ytVideoId(v)}/hqdefault.jpg`,
    duration_sec: v.duration_sec ?? v.durationSec ?? null,
  });

  const openChannel = async (channel, q = '', pageToken = '') => {
    const cid = ytChannelId(channel);
    setBusy(pageToken ? 'more' : 'browse'); setError(null);
    try {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (pageToken) params.set('pageToken', pageToken);
      const d = await api(`/api/youtube/channel/${encodeURIComponent(cid)}/videos${params.toString() ? `?${params}` : ''}`);
      setBrowse((prev) => ({
        channel: d.channel || channel,
        videos: pageToken ? [...(prev?.videos || []), ...(d.videos || [])] : (d.videos || []),
        nextPageToken: d.nextPageToken || '',
      }));
      if (!pageToken) setChecked(new Set());
    } catch (e) { fail(e); } finally { setBusy(''); }
  };

  const search = async (e, pageToken = '') => {
    e?.preventDefault();
    const q = query.trim();
    if (!q && !pageToken) return;
    setError(null); setNotice('');
    // Pasted channel URL / @handle in the Channels tab resolves directly.
    if (tab === 'channel' && looksLikeChannelRef(q) && !pageToken) {
      setBusy('search');
      try {
        const d = await api(`/api/youtube/resolve-channel?input=${encodeURIComponent(q)}`);
        const channel = d.channel || d;
        if (!ytChannelId(channel)) throw new Error('Could not find that channel — check the link or handle.');
        await openChannel(channel);
      } catch (err) { fail(err); } finally { setBusy(''); }
      return;
    }
    setBusy(pageToken ? 'more' : 'search');
    try {
      const params = new URLSearchParams({ q, type: tab });
      if (pageToken) params.set('pageToken', pageToken);
      const d = await api(`/api/youtube/search?${params}`);
      if (tab === 'video') {
        setVideos((prev) => (pageToken ? [...(prev || []), ...(d.videos || d.results || [])] : (d.videos || d.results || [])));
      } else {
        setYtChannels((prev) => (pageToken ? [...(prev || []), ...(d.channels || d.results || [])] : (d.channels || d.results || [])));
      }
      setNextPage(d.nextPageToken || '');
      if (!pageToken) setChecked(new Set());
    } catch (err) { fail(err); } finally { setBusy(''); }
  };

  const addVideos = async (list) => {
    if (!target) {
      setError(new Error('Create a channel of your own first — Store channels are view-only and cannot receive shows.'));
      return;
    }
    setBusy('add'); setError(null); setNotice('');
    const pos = position === 'beginning' ? { position: 0 } : {};
    try {
      let added; let skipped;
      if (list.length === 1) {
        const v = videoPayload(list[0]);
        await api(`/api/channels/${target.id}/shows`, {
          method: 'POST',
          body: { ...v, youtubeUrl: `https://www.youtube.com/watch?v=${v.youtube_video_id}`, durationSec: v.duration_sec, ...pos },
        });
        added = 1; skipped = 0;
      } else {
        const d = await api(`/api/channels/${target.id}/shows/bulk`, {
          method: 'POST', body: { videos: list.map(videoPayload), ...pos },
        });
        added = Array.isArray(d.added) ? d.added.length : (d.added ?? list.length);
        skipped = Array.isArray(d.skipped) ? d.skipped.length : (d.skipped ?? 0);
      }
      setChecked(new Set());
      setNotice(`Added ${added} show${added === 1 ? '' : 's'} to “${target.name}”`
        + (skipped ? ` · ${skipped} skipped (already there)` : '') + '.');
      onAdded?.(target.id);
    } catch (err) {
      if (err.status === 409) {
        setNotice(`Already in “${target.name}” — that video is a duplicate, so nothing was added.`);
      } else fail(err);
    } finally { setBusy(''); }
  };

  const currentVideos = browse ? browse.videos : videos;
  const selectedVideos = (currentVideos || []).filter((v) => checked.has(ytVideoId(v)));
  const videoGrid = (list) => (
    <div className="yt-grid stagger">
      {list.map((v) => {
        const id = ytVideoId(v);
        const dur = fmtClockDuration(v.duration_sec ?? v.durationSec);
        return (
          <article key={id} className={`yt-card ${checked.has(id) ? 'checked' : ''}`}>
            <label className="yt-thumb">
              <img src={v.thumbnail || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`}
                alt="" loading="lazy" onError={(e) => { e.currentTarget.style.opacity = '0'; }} />
              {dur && <span className="yt-duration">{dur}</span>}
              <input type="checkbox" checked={checked.has(id)}
                aria-label={`Select ${v.title}`}
                onChange={() => toggleChecked(id)} />
              <span className="yt-check" aria-hidden="true"><Icon d={I.check} size={14} /></span>
            </label>
            <div className="yt-card-body">
              <h3>{v.title}</h3>
              <p className="muted small">{v.channel_title || v.channelTitle || ''}</p>
              <button className="btn btn-primary btn-sm full" disabled={busy === 'add' || !target}
                onClick={() => addVideos([v])}>Add</button>
            </div>
          </article>
        );
      })}
    </div>
  );

  return (
    <section className="panel yt-search" id="youtube-search">
      <div className="section-head">
        <p className="eyebrow"><Icon d={I.search} size={14} /> YouTube</p>
        <h2>Add from YouTube</h2>
        <p className="muted">Search videos or channels, tick the ones you want, and add them to one of your channels.</p>
      </div>
      <GatedNotice error={error} />
      {notice && <p className="notice banner" role="status">{notice}</p>}

      <div className="yt-target row">
        <label>Add to channel
          <select aria-label="Target Telnexa channel" value={target?.id || ''}
            disabled={!editable.length}
            onChange={(e) => setTargetId(e.target.value)}>
            {editable.length === 0 && <option value="">No editable channel</option>}
            {editable.map((c) => (
              <option key={c.id} value={c.id}>
                {c.channelNumber != null ? `${c.channelNumber} · ` : ''}{c.name}
              </option>
            ))}
          </select>
        </label>
        <label>Position
          <select aria-label="Position in channel" value={position}
            onChange={(e) => setPosition(e.target.value)}>
            <option value="end">At the end</option>
            <option value="beginning">At the beginning</option>
          </select>
        </label>
        {selectedVideos.length > 0 && (
          <button className="btn btn-primary" disabled={busy === 'add' || !target}
            onClick={() => addVideos(selectedVideos)}>
            {busy === 'add' ? 'Adding…' : `Add selected (${selectedVideos.length})`}
          </button>
        )}
      </div>
      {editable.length === 0 && (
        <p className="muted small">
          You need a channel of your own to add shows to — channels added from the
          Store are view-only. Create one above first.
        </p>
      )}

      {autoSyncChannel && (
        <AutoSyncForm ytChannel={autoSyncChannel} editable={editable} target={target}
          setTargetId={setTargetId}
          onCancel={() => setAutoSyncChannel(null)}
          onDone={(d, tgt) => {
            setAutoSyncChannel(null);
            setNotice(`Auto-sync on: new uploads from “${autoSyncChannel.title}” will be added to “${tgt.name}” automatically (checked about every ${d.syncMinutes || 15} minutes)`
              + (d.addedCount ? ` · ${d.addedCount} latest video${d.addedCount === 1 ? '' : 's'} added now.` : '.')
              + (d.warning ? ` ${d.warning}` : ''));
            onAdded?.(tgt.id);
          }} />
      )}

      {browse ? (
        <div className="yt-browse page-in">
          <button className="btn btn-glass btn-sm" onClick={() => { setBrowse(null); setChecked(new Set()); }}>
            ← Back to search
          </button>
          <div className="yt-channel-head">
            {browse.channel.thumbnail
              ? <img className="yt-avatar" src={browse.channel.thumbnail} alt="" />
              : <span className="yt-avatar yt-avatar-fallback">{(browse.channel.title || '?').slice(0, 1)}</span>}
            <div>
              <h3>{browse.channel.title}</h3>
              <p className="muted small">
                {fmtCount(browse.channel.subscriber_count ?? browse.channel.subscriberCount)
                  && `${fmtCount(browse.channel.subscriber_count ?? browse.channel.subscriberCount)} subscribers`}
                {(browse.channel.video_count ?? browse.channel.videoCount) != null
                  && ` · ${fmtCount(browse.channel.video_count ?? browse.channel.videoCount)} videos`}
              </p>
              {browse.channel.description && <p className="muted small yt-channel-desc">{browse.channel.description}</p>}
              <button className="btn btn-primary btn-sm auto-sync-cta"
                onClick={() => { setAutoSyncChannel(browse.channel); setNotice(''); }}>
                <Icon d={I.restart} size={15} /> Auto-sync new uploads
              </button>
            </div>
          </div>
          <form className="row yt-searchbar" onSubmit={(e) => { e.preventDefault(); openChannel(browse.channel, browseQuery.trim()); }}>
            <label className="guide-search store-search-field">
              <Icon d={I.search} size={16} />
              <input aria-label="Search within this channel" placeholder={`Search in ${browse.channel.title}…`}
                value={browseQuery} onChange={(e) => setBrowseQuery(e.target.value)} />
            </label>
            <button className="btn btn-glass" disabled={busy === 'browse'}>Search</button>
          </form>
          {busy === 'browse' && <SkeletonRows count={3} className="skeleton-grid" />}
          {busy !== 'browse' && browse.videos.length === 0
            && <p className="muted">No videos found in this channel{browseQuery ? ` for “${browseQuery}”` : ''}.</p>}
          {browse.videos.length > 0 && videoGrid(browse.videos)}
          {browse.nextPageToken && (
            <button className="btn btn-glass full" disabled={busy === 'more'}
              onClick={() => openChannel(browse.channel, browseQuery.trim(), browse.nextPageToken)}>
              {busy === 'more' ? 'Loading…' : 'Load more videos'}
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="tabs yt-tabs" role="tablist" aria-label="YouTube search type">
            <button role="tab" aria-selected={tab === 'video'} className={tab === 'video' ? 'on' : ''}
              onClick={() => setTab('video')}>Videos</button>
            <button role="tab" aria-selected={tab === 'channel'} className={tab === 'channel' ? 'on' : ''}
              onClick={() => setTab('channel')}>Channels</button>
          </div>
          <form className="row yt-searchbar" onSubmit={search}>
            <label className="guide-search store-search-field">
              <Icon d={I.search} size={16} />
              <input aria-label={tab === 'video' ? 'Search YouTube videos' : 'Search YouTube channels'}
                placeholder={tab === 'video'
                  ? 'Search YouTube videos…'
                  : 'Search channels, or paste a channel URL / @handle…'}
                value={query} onChange={(e) => setQuery(e.target.value)} />
              {query && (
                <button type="button" aria-label="Clear search" onClick={() => setQuery('')}>
                  <Icon d={I.x} size={14} />
                </button>
              )}
            </label>
            <button className="btn btn-primary" disabled={busy === 'search' || !query.trim()}>
              {busy === 'search' ? 'Searching…' : 'Search'}
            </button>
          </form>

          {busy === 'search' && <SkeletonRows count={3} className="skeleton-grid" />}
          {tab === 'video' && busy !== 'search' && videos && videos.length === 0
            && <p className="muted">No videos found for “{query}”. Try different words.</p>}
          {tab === 'video' && videos?.length > 0 && videoGrid(videos)}
          {tab === 'channel' && busy !== 'search' && ytChannels && ytChannels.length === 0
            && <p className="muted">No channels found for “{query}”. Try a name, or paste the channel URL / @handle.</p>}
          {tab === 'channel' && ytChannels?.length > 0 && (
            <div className="yt-channel-list stagger">
              {ytChannels.map((c) => (
                <div key={ytChannelId(c)} className="yt-channel-row">
                <button className="yt-channel-main" onClick={() => openChannel(c)}>
                  {c.thumbnail
                    ? <img className="yt-avatar" src={c.thumbnail} alt="" loading="lazy" />
                    : <span className="yt-avatar yt-avatar-fallback">{(c.title || '?').slice(0, 1)}</span>}
                  <span className="guide-name">{c.title}
                    <small>
                      {fmtCount(c.subscriber_count ?? c.subscriberCount)
                        && `${fmtCount(c.subscriber_count ?? c.subscriberCount)} subscribers`}
                      {(c.video_count ?? c.videoCount) != null
                        && ` · ${fmtCount(c.video_count ?? c.videoCount)} videos`}
                      {c.description ? ` · ${c.description}` : ''}
                    </small>
                  </span>
                  <span className="card-link">Browse →</span>
                </button>
                <button className="btn btn-glass btn-sm auto-sync-row-btn"
                  onClick={() => { setAutoSyncChannel(c); setNotice(''); }}>
                  <Icon d={I.restart} size={14} /> Auto-sync
                </button>
                </div>
              ))}
            </div>
          )}
          {nextPage && busy !== 'search' && (
            <button className="btn btn-glass full" disabled={busy === 'more'}
              onClick={(e) => search(e, nextPage)}>
              {busy === 'more' ? 'Loading…' : 'Load more'}
            </button>
          )}
          {!videos && !ytChannels && busy !== 'search' && (
            <p className="muted small">
              Tip: in the Channels tab you can paste a channel link or @handle to
              jump straight to its videos.
            </p>
          )}
        </>
      )}
    </section>
  );
}

/* Studio: add a movie / episode / show from a direct or embed URL. */
function validateSourceUrl(raw) {
  const url = String(raw || '').trim();
  if (!url) return { error: 'Paste a video URL first.' };
  let parsed;
  try { parsed = new URL(url); } catch { return { error: 'That does not look like a valid URL.' }; }
  if (!/^https?:$/.test(parsed.protocol)) return { error: 'Only http(s) video URLs are supported.' };
  if (/youtube\.com|youtu\.be/i.test(parsed.hostname)) {
    return { error: 'That is a YouTube link — use “Add from YouTube” above, or paste it as a show in the channel.' };
  }
  const clean = parsed.pathname.toLowerCase();
  if (/\.(mkv|avi|mov|wmv|flv|mpd|ts)$/.test(clean)) {
    return { error: `Unsupported format (${clean.split('.').pop().toUpperCase()}). `
      + 'Supported: MP4, WebM, HLS (.m3u8), or a legal embed page URL.' };
  }
  const type = detectSourceType(url) || 'embed';
  const warning = parsed.protocol === 'http:' && window.location.protocol === 'https:'
    ? 'Heads up: this is an http:// link on an https:// page — browsers may block it as mixed content. An https:// link works best.'
    : '';
  return { type, url, warning };
}

/* v11.4.9: upload a video file from this device (phone/laptop) into a
   channel. Chunked + resumable, direct to R2; Telnexa controls on play. */
function DeviceUploadForm({ channels, selected, onAdded }) {
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState('');
  const [status, setStatus] = useState(null);
  const [prog, setProg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);
  const [msg, setMsg] = useState('');
  const upRef = useRef(null);
  const editable = (channels || []).filter((c) => !isViewOnly(c)
    && (c.isOwner || ['owner', 'editor'].includes(c.myRole)));
  const target = editable.find((c) => c.id === selected?.channel?.id) || editable[0] || null;
  useEffect(() => { api('/api/studio/video-upload/status').then(setStatus).catch(() => setStatus(null)); }, []);
  const start = async () => {
    if (!file || !target) return;
    setBusy(true); setMsg(''); setPaused(false);
    try {
      const up = createUploader(file, { channelId: target.id, title: title || file.name,
        onProgress: setProg });
      upRef.current = up;
      const r = await up.start();
      await api(`/api/channels/${target.id}/shows`, { method: 'POST', body: {
        title: (title || file.name.replace(/\.[^.]+$/, '')).slice(0, 200),
        source_type: r.sourceType, source_url: r.publicUrl, media_type: 'movie' } });
      setMsg(`✅ “${title || file.name}” uploaded (${r.sizeLabel}) and added to “${target.name}”. It plays with Telnexa controls.`);
      setFile(null); setProg(null); onAdded?.(target.id);
    } catch (e) { setMsg(`⚠️ ${e.message}`); }
    finally { setBusy(false); }
  };
  return (
    <div className="device-upload">
      <h3>📤 Upload from this device</h3>
      <p className="muted small">Pick a video from your phone or laptop — up to 50GB per file,
        chunked so a network drop resumes instead of restarting. It plays with
        Telnexa controls, never the file's default player.</p>
      {status && !status.configured && <p className="notice banner" role="status">⚙️ {status.storageNote}</p>}
      {status?.guardBlocked && <p className="notice banner" role="status">🛑 {status.guardReason} — uploads paused by the storage guard.</p>}
      <label className="device-upload-pick">
        <input type="file" accept="video/mp4,video/webm,video/quicktime,video/x-m4v,.mp4,.webm,.mov,.m4v"
          onChange={(e) => { const f = e.target.files?.[0] || null; setFile(f);
            if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, '')); }} />
        <span>{file ? `🎬 ${file.name} · ${fmtSize(file.size)}` : 'Choose video file…'}</span>
      </label>
      {file && <p className="muted small">This file will use {fmtSize(file.size)} of storage.
        {status?.storageNote ? ` ${status.storageNote}` : ''}</p>}
      <label>Title<input value={title} onChange={(e) => setTitle(e.target.value)}
        placeholder="Show / movie title" /></label>
      {prog && <div className="upload-progress" role="progressbar" aria-valuenow={prog.pct}
        aria-valuemin="0" aria-valuemax="100">
        <i style={{ width: `${prog.pct}%` }} />
        <span>{prog.pct}% · {fmtSize(prog.sent)} / {fmtSize(prog.total)} · part {prog.doneParts}/{prog.totalParts}</span>
      </div>}
      <div className="upload-actions">
        {!busy && <button type="button" className="btn btn-primary" disabled={!file || !target}
          onClick={start}>Upload to {target ? `“${target.name}”` : 'channel'}</button>}
        {busy && !paused && <button type="button" className="btn btn-glass"
          onClick={() => { upRef.current?.pause(); setPaused(true); }}>⏸ Pause</button>}
        {busy && paused && <button type="button" className="btn btn-primary"
          onClick={() => { upRef.current?.resume(); setPaused(false); }}>▶ Resume</button>}
        {busy && <button type="button" className="btn btn-danger-ghost"
          onClick={() => upRef.current?.cancel()}>✕ Cancel upload</button>}
      </div>
      {msg && <p role="status" className="small">{msg}</p>}
      <p className="muted small">Only upload content you own or have the rights to use.</p>
    </div>
  );
}

function CustomSourceForm({ channels, selected, onAdded }) {
  const [form, setForm] = useState({ url: '', title: '', poster: '', mediaType: 'movie',
    season: '1', episode: '1', durationMin: '', scheduleTime: '' });
  const [targetId, setTargetId] = useState('');
  const [position, setPosition] = useState('end');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const editable = (channels || []).filter((c) => !isViewOnly(c)
    && (c.isOwner || ['owner', 'editor'].includes(c.myRole)));
  const target = editable.find((c) => c.id === targetId)
    || editable.find((c) => c.id === selected?.channel?.id) || editable[0] || null;
  const check = form.url.trim() ? validateSourceUrl(form.url) : {};
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const submit = async (e) => {
    e.preventDefault(); setError(null); setNotice('');
    const v = validateSourceUrl(form.url);
    if (v.error) { setError(new Error(v.error)); return; }
    if (!target) {
      setError(new Error('Create a channel of your own first — Store channels are view-only.'));
      return;
    }
    if (!form.title.trim()) { setError(new Error('Give it a title.')); return; }
    setBusy(true);
    try {
      const body = {
        title: form.title.trim(),
        source_type: v.type,
        source_url: v.url,
        poster_url: form.poster || null,
        media_type: form.mediaType,
        season_number: form.mediaType === 'episode' ? Number(form.season) || null : null,
        episode_number: form.mediaType === 'episode' ? Number(form.episode) || null : null,
        durationSec: form.durationMin ? Math.round(Number(form.durationMin) * 60) : null,
        duration_sec: form.durationMin ? Math.round(Number(form.durationMin) * 60) : null,
        scheduleTime: form.scheduleTime || null,
        ...(position === 'beginning' ? { position: 0 } : {}),
      };
      await api(`/api/channels/${target.id}/shows`, { method: 'POST', body });
      setNotice(`“${body.title}” added to “${target.name}”.`);
      setForm({ url: '', title: '', poster: '', mediaType: form.mediaType,
        season: form.season, episode: String((Number(form.episode) || 1) + 1),
        durationMin: '', scheduleTime: '' });
      onAdded?.(target.id);
    } catch (err) {
      if (err.status === 409) setNotice(`Already in “${target.name}” — that URL is a duplicate.`);
      else setError(asErr(err));
    } finally { setBusy(false); }
  };
  return (
    <section className="panel custom-source" id="add-movie">
      <div className="section-head">
        <p className="eyebrow"><Icon d={I.play} size={14} /> Your own media</p>
        <h2>Add movie / episode</h2>
        <p className="muted">
          Add a direct MP4, WebM or HLS (.m3u8) stream, or a legal embed URL
          (for example your own hosted player). Only add content you have the
          rights to use.
        </p>
      </div>
      <GatedNotice error={error} />
      {notice && <p className="notice banner" role="status">{notice}</p>}
      <form className="form" onSubmit={submit}>
        <label>Video URL
          <input required inputMode="url" placeholder="https://example.com/movie.mp4  ·  .webm  ·  .m3u8  ·  embed page"
            value={form.url} onChange={(e) => set({ url: e.target.value })} />
          {form.url.trim() && (check.error
            ? <small className="error">{check.error}</small>
            : <small className="muted">
                Detected: {check.type === 'hls' ? 'HLS stream' : check.type === 'embed'
                  ? 'Embed page (the site must allow framing)' : `${check.type.toUpperCase()} file`}
                {check.warning ? ` · ${check.warning}` : ''}
              </small>)}
        </label>
        <div className="form-grid">
          <label>Title<input required placeholder="e.g. The Big Film" value={form.title}
            onChange={(e) => set({ title: e.target.value })} /></label>
          <label>Type
            <select value={form.mediaType} onChange={(e) => set({ mediaType: e.target.value })}>
              <option value="movie">Movie</option>
              <option value="episode">Episode</option>
              <option value="show">Show</option>
            </select>
          </label>
        </div>
        {form.mediaType === 'episode' && (
          <div className="form-grid">
            <label>Season<input type="number" min="0" max="99" value={form.season}
              onChange={(e) => set({ season: e.target.value })} /></label>
            <label>Episode<input type="number" min="0" max="999" value={form.episode}
              onChange={(e) => set({ episode: e.target.value })} /></label>
          </div>
        )}
        <ImageField label="Poster" value={form.poster} fallbackName={form.title}
          setError={setError} onChange={(v) => set({ poster: v })} />
        <div className="form-grid">
          <label>Duration (minutes, optional)
            <input type="number" min="1" placeholder="e.g. 105" value={form.durationMin}
              onChange={(e) => set({ durationMin: e.target.value })} /></label>
          <label>Daily start time (optional)
            <input type="time" value={form.scheduleTime}
              onChange={(e) => set({ scheduleTime: e.target.value })} /></label>
        </div>
        <div className="form-grid">
          <label>Add to channel
            <select aria-label="Target channel" value={target?.id || ''} disabled={!editable.length}
              onChange={(e) => setTargetId(e.target.value)}>
              {editable.length === 0 && <option value="">No editable channel</option>}
              {editable.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.channelNumber != null ? `${c.channelNumber} · ` : ''}{c.name}
                </option>
              ))}
            </select>
          </label>
          <label>Position
            <select value={position} onChange={(e) => setPosition(e.target.value)}>
              <option value="end">At the end</option>
              <option value="beginning">At the beginning</option>
            </select>
          </label>
        </div>
        {editable.length === 0 && (
          <p className="muted small">You need a channel of your own first — Store channels are view-only.</p>
        )}
        <p className="muted small rights-note">
          Only add content you have the rights to use. Direct links must allow
          playback from other sites (CORS) and https links work best; some embed
          sites block framing and will show a blank player.
        </p>
        <button className="btn btn-primary full" disabled={busy || !target || !!check.error}>
          {busy ? 'Adding…' : `Add ${form.mediaType} to ${target ? `“${target.name}”` : 'channel'}`}
        </button>
      </form>
    </section>
  );
}

/* v7: 24/7 auto programming settings for a channel (Studio). */
const CHANNEL_CATEGORIES = ['General', 'News', 'Movies', 'Music', 'Kids', 'Sports',
  'Comedy', 'Drama', 'Documentary', 'Devotional', 'Education', 'Food', 'Travel',
  'Tech', 'Gaming', 'Lifestyle'];
function CategorySelect({ value, onChange, label = 'Category' }) {
  return (
    <label>{label}
      <select value={value || 'General'} onChange={(e) => onChange(e.target.value)}>
        {CHANNEL_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
    </label>
  );
}
function ChannelProgramming({ channel, shows, onChanged }) {
  const [settings, setSettings] = useState(null);
  const [preview, setPreview] = useState([]);
  const [seriesFlow, setSeriesFlow] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [pinShowId, setPinShowId] = useState('');
  const [pinTime, setPinTime] = useState('20:00');

  const load = useCallback(() => {
    api(`/api/channels/${channel.id}/programming`)
      .then((d) => {
        setSettings(d.settings);
        setPreview(d.preview?.programmes || []);
        setSeriesFlow(d.preview?.seriesFlow || []);
      })
      .catch((e) => setError(e.message));
  }, [channel.id]);
  useEffect(load, [load]);
  useEffect(() => { if (shows?.length && !pinShowId) setPinShowId(shows[0].id); }, [shows, pinShowId]);

  if (!settings) {
    return (
      <section className="form inset programming-box">
        <h3>24/7 auto programming</h3>
        <p className="muted small">{error || 'Loading programming settings…'}</p>
      </section>
    );
  }
  const set = (patch) => setSettings((s) => ({ ...s, ...patch }));
  const refreshPreview = async (next) => {
    try {
      const d = await api(`/api/channels/${channel.id}/programming/preview`, {
        method: 'POST', body: { settings: next },
      });
      setPreview(d.preview?.programmes || []);
      setSeriesFlow(d.preview?.seriesFlow || []);
      setError('');
    } catch (err) { setError(err.message); }
  };
  const save = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      const d = await api(`/api/channels/${channel.id}/programming`, {
        method: 'PATCH', body: { settings },
      });
      setSettings(d.settings);
      setPreview(d.preview?.programmes || []);
      setSeriesFlow(d.preview?.seriesFlow || []);
      setNotice(settings.enabled
        ? '24/7 auto programming is ON — the guide and TV now follow the generated schedule.'
        : '24/7 auto programming is off — manual schedule/rotation applies.');
      onChanged?.();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const toggle = (key, label, hint) => (
    <label className="toggle-row" key={key}>
      <input type="checkbox" checked={!!settings[key]}
        onChange={(e) => { const next = { ...settings, [key]: e.target.checked }; setSettings(next); refreshPreview(next); }} />
      <span>{label}<small>{hint}</small></span>
    </label>
  );
  const showTitle = (id) => shows?.find((s) => s.id === id)?.title || 'Show';
  return (
    <section className="form inset programming-box">
      <h3>24/7 auto programming</h3>
      <p className="muted small">
        Fill the whole day automatically from this channel's shows — like a real TV
        network. New auto-synced uploads join the rotation. Scheduled and pinned
        shows always win their slot. No AI key needed.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
      {toggle('enabled', 'Enable 24/7 auto programming', 'Guide, TV and catch-up follow the generated day.')}
      {toggle('seriesDailyFlow', '📺 Series daily flow — next episode next day',
        'Like real TV: today Ep N at its fixed time, tomorrow Ep N+1. New episodes join the queue automatically.')}
      {settings.seriesDailyFlow !== false && (
        <div className="series-flow-box">
          {seriesFlow.length ? seriesFlow.map((f) => (
            <div className="series-flow-row" key={f.key}>
              <span className="guide-name">{f.name}
                <small>{f.count} episodes · daily {f.slotTime}</small>
              </span>
              <span className="series-flow-eps">
                <span>Today <strong>{f.today.label}</strong></span>
                <span>Tomorrow <strong>{f.tomorrow.label}</strong></span>
              </span>
            </div>
          )) : <p className="muted small">No numbered series yet — add shows titled “Ep 1”, “Episode 2”, “Part 1”… and they will flow one episode per day.</p>}
        </div>
      )}
      {settings.enabled && (
        <>
          {toggle('shuffle', 'Smart shuffle', 'Off = play in list order, still respecting the rules below.')}
          {toggle('dayparts', 'Daypart rules', 'Kids/education in the morning, movies/drama in the evening, etc. (uses show categories).')}
          {toggle('premierePriority', 'Premiere priority', 'New uploads get prime-time slots first.')}
          <div className="form-grid">
            <label>No-repeat window (hours)
              <input type="number" min="0" max="24" value={settings.noRepeatHours}
                onChange={(e) => set({ noRepeatHours: Number(e.target.value) })} />
            </label>
            <label>Regenerate schedule
              <select value={settings.regenerate}
                onChange={(e) => { const next = { ...settings, regenerate: e.target.value }; setSettings(next); refreshPreview(next); }}>
                <option value="daily">Every day</option>
                <option value="weekly">Every week</option>
              </select>
            </label>
          </div>
          <div className="pin-box">
            <h4>Pinned shows <small>(manual override — always at this time)</small></h4>
            {(settings.pins || []).map((pin, i) => (
              <div key={`${pin.showId}-${pin.time}-${i}`} className="pin-row">
                <span className="guide-name">{showTitle(pin.showId)}<small>Daily at {pin.time}</small></span>
                <button type="button" className="btn btn-danger-ghost btn-sm" onClick={() => {
                  const next = { ...settings, pins: settings.pins.filter((_, j) => j !== i) };
                  setSettings(next); refreshPreview(next);
                }}>Remove pin</button>
              </div>
            ))}
            {shows?.length > 0 && (
              <div className="form-grid pin-add">
                <label>Pin show
                  <select value={pinShowId} onChange={(e) => setPinShowId(e.target.value)}>
                    {shows.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
                  </select>
                </label>
                <label>At time
                  <input type="time" value={pinTime} onChange={(e) => setPinTime(e.target.value)} />
                </label>
                <button type="button" className="btn btn-glass btn-sm" onClick={() => {
                  if (!pinShowId || !pinTime) return;
                  const next = {
                    ...settings,
                    pins: [...(settings.pins || []), { showId: pinShowId, time: pinTime, days: null }],
                  };
                  setSettings(next); refreshPreview(next);
                }}>Add pin</button>
              </div>
            )}
          </div>
          <div className="programming-preview" aria-label="Today's generated schedule preview">
            <h4>Today's generated schedule <small>{preview.length} programmes</small></h4>
            <div className="programming-preview-list">
              {preview.slice(0, 14).map((p) => (
                <p key={p.id} className={p.status === 'live' ? 'live' : ''}>
                  <span className="epg-time">{fmtTime(p.startsAt)}–{fmtTime(p.endsAt)}</span>
                  <span>{p.show.title}</span>
                  {p.status === 'live' && <span className="prog-badge live">LIVE</span>}
                  {p.isNew && <span className="prog-badge new">NEW</span>}
                  {p.source !== 'auto' && <span className="prog-badge pinned">{p.source.toUpperCase()}</span>}
                </p>
              ))}
              {preview.length > 14 && <p className="muted small">…and {preview.length - 14} more in the guide.</p>}
              {!preview.length && <p className="muted small">Add shows first — the schedule builds itself from them.</p>}
            </div>
          </div>
        </>
      )}
      <div className="row">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>
          {busy ? 'Saving…' : 'Save programming'}
        </button>
        <button type="button" className="btn btn-glass" onClick={() => {
          const next = { ...settings, seedOffset: (settings.seedOffset || 0) + 1 };
          setSettings(next); refreshPreview(next);
        }}>Shuffle again</button>
      </div>
    </section>
  );
}

function Studio({ user, setUser }) {
  const [channels, setChannels] = useState([]);
  const [selected, setSelected] = useState(null);
  const [channelForm, setChannelForm] = useState(emptyChannelForm());
  const [newSync, setNewSync] = useState(emptyAutoSync());
  const [offerCreateWithoutSync, setOfferCreateWithoutSync] = useState(false);
  const [editForm, setEditForm] = useState(emptyChannelForm());
  const [showForm, setShowForm] = useState({ title: '', youtubeUrl: '', scheduleTime: '', durationMin: '', category: 'General', description: '' });
  const [editingShow, setEditingShow] = useState(null);
  const [editShowForm, setEditShowForm] = useState({ title: '', scheduleTime: '', durationMin: '' });
  const [joinCode, setJoinCode] = useState('');
  const [mediaFilter, setMediaFilter] = useState('all');
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [studioTab, setStudioTab] = useState('shows');
  const [params] = useSearchParams();
  const editDirtyRef = useRef(false);
  const dragShowRef = useRef(null);

  const loadChannels = useCallback(async () => {
    const d = await api('/api/channels'); setChannels(d.channels); setLoading(false);
  }, []);
  const loadChannel = useCallback(async (id, forceForm = true) => {
    const d = await api(`/api/channels/${id}`);
    setSelected(d);
    // Live socket reloads must not wipe unsaved edits (this could eat a
    // just-typed logo URL before Save was pressed).
    if (forceForm || !editDirtyRef.current) {
      editDirtyRef.current = false;
      setEditForm({
        name: d.channel.name,
        description: d.channel.description || '',
        channelNumber: d.channel.channelNumber ?? '',
        logoUrl: d.channel.logoUrl || d.channel.logo_url || '',
        isPublic: !!d.channel.isPublic,
        premiumOnly: !!d.channel.premiumOnly,
        category: d.channel.category || 'General',
      });
    }
    return d;
  }, []);

  useEffect(() => {
    if (!user) return;
    loadChannels().catch((e) => { setError(asErr(e)); setLoading(false); });
    const join = params.get('join');
    if (join) setJoinCode(join);
  }, [user, loadChannels, params]);

  useEffect(() => {
    if (!selected?.channel?.id) return;
    const socket = getSocket();
    socket.emit('channel:join', selected.channel.id);
    const reload = () => { loadChannel(selected.channel.id, false).catch(() => {}); loadChannels().catch(() => {}); };
    socket.on('channel:updated', reload);
    socket.on('show:updated', reload);
    return () => { socket.off('channel:updated', reload); socket.off('show:updated', reload); };
  }, [selected?.channel?.id, loadChannel, loadChannels]);

  if (!user) {
    return (
      <main className="page narrow center page-in">
        <div className="auth-wrap">
        <PosterCollage posters={DEMO_POSTERS} className="poster-collage--auth" />
        <div className="auth-card login-gate">
          <span className="logo-mark big"><Icon d={I.sliders} size={26} /></span>
          <h1>Channel studio</h1>
          <p className="muted">Login to design your channels and shows.</p>
          <ul className="gate-points"><li>Create channels</li><li>Schedule shows</li><li>AI channel builder</li></ul>
          <div className="login-gate-actions">
            <Link className="btn btn-primary btn-lg full" to="/login?next=%2Fstudio">Login</Link>
            <Link className="btn btn-glass btn-lg full" to="/store">Browse the Store</Link>
          </div>
        </div>
        </div>
      </main>
    );
  }
  if (!user.isUploader) {
    return (
      <main className="page narrow page-in">
        <div className="page-head section-head">
          <div>
            <p className="eyebrow"><Icon d={I.sliders} size={14} /> Studio</p>
            <h1>Studio is for uploaders</h1>
            <p className="muted">You can watch, use the guide and remote, and add Store channels. Become an uploader to create your own channels.</p>
          </div>
        </div>
        <BecomeUploader user={user} setUser={setUser} />
        <AiHelp />
      </main>
    );
  }
  const act = (fn) => async (e) => {
    e?.preventDefault(); setError(null); setNotice('');
    try { await fn(); } catch (err) { setError(asErr(err)); }
  };
  const ownChannels = channels.filter((c) => !isViewOnly(c) || c.isOwner);
  const storeChannels = channels.filter((c) => isViewOnly(c) && !c.isOwner);
  const selectedViewOnly = !!selected && isViewOnly(selected.channel) && !selected.channel.isOwner;
  const reorderShows = async (nextShows) => {
    const prev = selected.shows;
    setSelected({ ...selected, shows: nextShows }); // optimistic
    try {
      await api(`/api/channels/${selected.channel.id}/shows/reorder`,
        { method: 'PATCH', body: { showIds: nextShows.map((x) => x.id) } });
      setNotice('Show order saved.');
    } catch (err) {
      setSelected({ ...selected, shows: prev }); // rollback
      setError(asErr(err));
    }
  };
  const moveShow = (from, to) => {
    if (to < 0 || to >= selected.shows.length || from === to) return;
    const next = [...selected.shows];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    reorderShows(next);
  };
  const myRole = channels.find((c) => c.id === selected?.channel?.id)?.myRole;
  const canEdit = !selectedViewOnly && ['owner', 'editor'].includes(myRole);
  const showPayload = (f) => ({
    title: f.title,
    ...(f.youtubeUrl !== undefined ? { youtubeUrl: f.youtubeUrl } : {}),
    scheduleTime: f.scheduleTime || null,
    durationSec: f.durationMin === '' || f.durationMin == null ? null : Math.round(Number(f.durationMin) * 60),
    category: f.category || 'General',
    description: f.description || '',
  });

  return (
    <main className="page page-in">
      <div className="page-head section-head">
        <div>
          <p className="eyebrow"><Icon d={I.sliders} size={14} /> Studio</p>
          <h1>Design your channels</h1>
          <p className="muted">Logos, numbers, schedules and sharing — your line-up, your rules.</p>
        </div>
        <Link className="btn btn-glass" to="/remote"><Icon d={I.remote} size={18} /> Open remote</Link>
      </div>
      <GatedNotice error={error} />
      {notice && <p className="notice banner" role="status">{notice}</p>}
      <StudioTabs tab={studioTab} setTab={setStudioTab} />
      <div className="studio-step-v106" aria-label="Create a channel steps">
        <span>1 · Create or pick a channel</span><span>2 · Add shows</span><span>3 · Schedule &amp; share</span>
      </div>
      {studioTab === 'ai' && <>
      <AiChannelGenerator onCreated={async (channel) => {
        await loadChannels();
        if (channel?.id) await loadChannel(channel.id);
      }} />
      <PlaylistToChannels onCreated={async () => { await loadChannels(); }} />
      </>}

      <div className="grid2">
        <section className="panel">
          <div className="section-head">
            <p className="eyebrow">Line-up</p>
            <h2>My channels</h2>
          </div>
          {loading && channels.length === 0 && <SkeletonRows count={3} />}
          {!loading && ownChannels.length === 0 && <p className="muted">No channels of your own yet. Create your first one below, or add one from the Store.</p>}
          <div className="channel-list stagger">
            {ownChannels.map((c, i) => (
              <div key={c.id} className={`channel-row ${selected?.channel?.id === c.id ? 'active' : ''}`}>
                <button className="channel-main" onClick={() => loadChannel(c.id)}>
                  <span className="epg-num">{c.channelNumber ?? i + 1}</span>
                  <Logo channel={c} size={38} />
                  <span className="guide-name">{c.name}
                    <small>{c.description || 'No description'} · {c.myRole}{c.isPublic ? ' · public' : ''}</small>
                    {c.featured && <span className="featured-badge">Featured</span>}
                  </span>
                </button>
                {c.myRole === 'owner' && (
                  <button className="btn btn-danger-ghost btn-sm" onClick={act(async () => {
                    if (!await confirmDialog(`Delete channel "${c.name}"?`)) return;
                    await api(`/api/channels/${c.id}`, { method: 'DELETE' });
                    setSelected(null); await loadChannels();
                  })}>Delete</button>
                )}
              </div>
            ))}
          </div>

          {storeChannels.length > 0 && (
            <div className="store-added-section">
              <h3>Added from Store <span className="viewonly-badge">View only</span></h3>
              <p className="muted small">These play in your guide and on your remote. The owner controls the shows — you can only remove them.</p>
              <div className="channel-list stagger">
                {storeChannels.map((c) => (
                  <div key={c.id} className="channel-row">
                    <span className="channel-main channel-main--static">
                      <span className="epg-num">{c.channelNumber ?? '–'}</span>
                      <Logo channel={c} size={38} />
                      <span className="guide-name">{c.name}
                        <small>{c.description || 'Public channel'} · view only</small>
                      </span>
                    </span>
                    <button className="btn btn-danger-ghost btn-sm" onClick={act(async () => {
                      await api(`/api/channels/${c.id}/subscription`, { method: 'DELETE' });
                      if (selected?.channel?.id === c.id) setSelected(null);
                      await loadChannels();
                      setNotice(`“${c.name}” removed from your channels.`);
                    })}>Remove</button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <form className="form inset" onSubmit={act(async () => {
            const sync = autoSyncPayload(newSync);
            setOfferCreateWithoutSync(false);
            let d;
            try {
              d = await api('/api/channels', {
                method: 'POST',
                body: { ...channelPayload(channelForm), ...(sync ? { autoSync: sync } : {}) },
              });
            } catch (err) {
              // Bad @handle: nothing was created. Offer creating the
              // channel on its own instead of a broken follow.
              if (sync && String(err.code || '').startsWith('yt_')) setOfferCreateWithoutSync(true);
              throw err;
            }
            setChannelForm(emptyChannelForm()); setNewSync(emptyAutoSync());
            await loadChannels(); await loadChannel(d.channel.id);
            setNotice(d.follow
              ? `Channel "${d.channel.name}" created with auto-sync on${d.addedCount ? ` · ${d.addedCount} existing video${d.addedCount === 1 ? '' : 's'} added` : ''}. New uploads will be added automatically.`
              : `Channel "${d.channel.name}" created. Add shows on the right.`);
            if (d.warning) setError(new Error(d.warning));
          })}>
            <h3>New channel</h3>
            <ChannelFields form={channelForm} setForm={setChannelForm} setError={setError} idPrefix="new" showLogoOnVideo />
            <CreateChannelAutoSync value={newSync} setValue={setNewSync}
              channelForm={channelForm} setChannelForm={setChannelForm} />
            <button className="btn btn-primary full">
              {autoSyncPayload(newSync) ? 'Create channel + start auto-sync' : 'Create channel'}
            </button>
            {offerCreateWithoutSync && (
              <button type="button" className="btn btn-glass full" onClick={act(async () => {
                const d = await api('/api/channels',
                  { method: 'POST', body: channelPayload(channelForm) });
                setChannelForm(emptyChannelForm()); setNewSync(emptyAutoSync());
                setOfferCreateWithoutSync(false);
                await loadChannels(); await loadChannel(d.channel.id);
                setNotice(`Channel "${d.channel.name}" created without auto-sync. You can add an @handle later in its Auto-sync section.`);
              })}>
                Create channel without auto-sync
              </button>
            )}
          </form>

          <PlaylistImport selected={selected} onImported={async (d) => {
            await loadChannels();
            if (d.channel?.id) await loadChannel(d.channel.id);
          }} />

          <form className="form inset" onSubmit={act(async () => {
            const d = await api('/api/channels/join', { method: 'POST', body: { shareCode: joinCode, role: 'viewer' } });
            setJoinCode(''); await loadChannels(); await loadChannel(d.channel.id);
            setNotice(`Joined "${d.channel.name}". Find it in your remote guide.`);
          })}>
            <h3>Join a shared channel</h3>
            <label>Share code<input placeholder="Code from a friend" value={joinCode} onChange={(e) => setJoinCode(e.target.value.toUpperCase())} /></label>
            <button className="btn btn-glass full">Join channel</button>
          </form>
        </section>

        <section className="panel">
          {!selected ? (
            <div className="empty-state">
              <span className="card-icon"><Icon d={I.tv} size={26} /></span>
              <h2>Pick a channel</h2>
              <p className="muted">Choose a channel on the left to add shows, schedule them, share the channel, and manage who can watch or edit.</p>
            </div>
          ) : <>
            <div className="channel-head">
              <Logo channel={selected.channel} size={58} />
              <div>
                <h2>{chanLabel(selected.channel)}</h2>
                <p className="muted">{selected.channel.description || 'No description'} · your role: {myRole || 'viewer'}{selected.channel.isPublic ? ' · public in Store' : ''}
                  {selectedViewOnly && <span className="viewonly-badge">Public · View only</span>}</p>
              </div>
            </div>

            {selectedViewOnly && (
              <p className="notice banner" role="status">
                Added from the Store — view only. The owner controls this channel.
                <button className="btn btn-danger-ghost btn-sm" onClick={act(async () => {
                  await api(`/api/channels/${selected.channel.id}/subscription`, { method: 'DELETE' });
                  setSelected(null); await loadChannels();
                })}>Remove from my channels</button>
              </p>
            )}
            {!selectedViewOnly && (
            <div className="share-box share-box--v6">
              <div>
                <span className="share-label"><Icon d={I.share} size={15} /> Share code</span>
                <strong className="code">{selected.channel.shareCode}</strong>
                <p className="muted">Send the share link anywhere — friends preview the channel and add it in one tap. Or they login → Studio → “Join a shared channel” → enter this code. Your edits appear live on their screen.</p>
              </div>
              <div className="share-actions">
                <button className="btn btn-glass btn-sm" onClick={act(async () => {
                  await navigator.clipboard?.writeText(selected.channel.shareCode);
                  setNotice('Share code copied.');
                })}>Copy code</button>
                <ShareMenu channel={selected.channel} className="btn btn-primary btn-sm" label="Share channel" />
                {canEdit && (
                  <button className="btn btn-ghost btn-sm" onClick={act(async () => {
                    await api(`/api/channels/${selected.channel.id}/share`, { method: 'POST', body: { regenerate: true } });
                    await loadChannel(selected.channel.id); setNotice('New share code generated. The old code no longer works.');
                  })}>New code</button>
                )}
              </div>
            </div>

            )}
            {myRole === 'owner' && <Suspense fallback={<p className="muted" role="status">Loading channel stats…</p>}><ChannelStats channelId={selected.channel.id} /></Suspense>}
            {canEdit && studioTab === 'settings' && (
              <form className="form inset" onSubmit={act(async () => {
                const d = await api(`/api/channels/${selected.channel.id}`,
                  { method: 'PATCH', body: channelPayload(editForm) });
                editDirtyRef.current = false;
                if (d.channel) {
                  // Refresh from the server response itself so the saved
                  // logo (URL or upload) shows immediately and persists.
                  setSelected((sel) => (sel ? { ...sel, channel: { ...sel.channel, ...d.channel } } : sel));
                  setChannels((cs) => cs.map((c) => (c.id === d.channel.id ? { ...c, ...d.channel } : c)));
                  setEditForm({
                    name: d.channel.name,
                    description: d.channel.description || '',
                    channelNumber: d.channel.channelNumber ?? '',
                    logoUrl: d.channel.logoUrl || d.channel.logo_url || '',
                    isPublic: !!d.channel.isPublic,
                    premiumOnly: !!d.channel.premiumOnly,
                    category: d.channel.category || 'General',
                  });
                } else {
                  await loadChannels(); await loadChannel(selected.channel.id);
                }
                setNotice('Channel updated — logo saved.');
              })}>
                <h3>Edit channel</h3>
                <ChannelFields form={editForm}
                  setForm={(f) => { editDirtyRef.current = true; setEditForm(f); }}
                  setError={setError} idPrefix="edit" />
                <button className="btn btn-glass">Save changes</button>
              </form>
            )}

            {canEdit && studioTab === 'schedule' && (
              <ChannelProgramming channel={selected.channel} shows={selected.shows}
                onChanged={() => { loadChannel(selected.channel.id, false).catch(() => {}); loadChannels().catch(() => {}); }} />
            )}
            {canEdit && studioTab === 'settings' && (
              <StudioLogoOverlay channel={selected.channel}
                onChanged={() => { loadChannel(selected.channel.id, false).catch(() => {}); loadChannels().catch(() => {}); }} />
            )}
            {canEdit && studioTab === 'settings' && (
              <StudioToolsV112 channel={selected.channel}
                onChanged={() => { loadChannel(selected.channel.id, false).catch(() => {}); loadChannels().catch(() => {}); }} />
            )}
            {canEdit && studioTab === 'settings' && (
              <><TrailerMaker channel={selected.channel} shows={selected.shows} /><TakeoverStudio /><ChannelAutoSync channel={selected.channel}
                onChanged={() => { loadChannel(selected.channel.id, false).catch(() => {}); loadChannels().catch(() => {}); }} /></>
            )}
            {canEdit && studioTab === 'ai' && (
              <AiAutoFillPanel channel={selected.channel}
                onChanged={() => { loadChannel(selected.channel.id, false).catch(() => {}); loadChannels().catch(() => {}); }} />
            )}
            {canEdit && studioTab === 'ai' && (
              <AiSmartPanel channel={selected.channel} setEditForm={setEditForm}
                onChanged={() => { loadChannel(selected.channel.id, false).catch(() => {}); loadChannels().catch(() => {}); }} />
            )}
            {canEdit && studioTab === 'ai' && (
              <AiStudioTools channel={selected.channel} setEditForm={setEditForm}
                onChanged={() => { loadChannel(selected.channel.id, false).catch(() => {}); }} />
            )}
            {canEdit && studioTab === 'ai' && (
              <StudioAi101 channel={selected.channel} shows={selected.shows}
                onChanged={() => { loadChannel(selected.channel.id, false).catch(() => {}); loadChannels().catch(() => {}); }} />
            )}

            {studioTab === 'shows' && <>
            <h3>Shows <span className="count-pill">{selected.shows.length}</span></h3>
            {canEdit && selected.shows.length > 1 && (
              <div className="row" style={{ margin: '0 0 8px' }}>
                <button type="button" className="btn btn-glass" onClick={async () => {
                  try {
                    const d = await api(`/api/channels/${selected.channel.id}/shows/auto-organise`, { method: 'POST', body: {} });
                    setSelected({ ...selected, shows: d.shows }); setNotice(d.message);
                  } catch (err) { setError(asErr(err)); }
                }}>🔢 Auto-organise by episode / part</button>
                <span className="muted small">Ep 1, Episode 2, E03, Part 1… sort automatically; new numbered shows organise on add/sync.</span>
              </div>
            )}
            <p className="muted small"><Icon d={I.calendar} size={14} /> Give shows a start time and duration to build a daily repeating schedule — the guide and TV follow it automatically. Shows without a time play in list order — drag, or use ↑ ↓, to reorder any time.</p>
            {selected.shows.length === 0 && <p className="muted">No shows yet — add a video link below and this channel is ready to air.</p>}
            <div className="seg media-filter" role="group" aria-label="Filter shows by type">
              {[['all', 'All'], ['show', 'Shows'], ['movie', 'Movies'], ['episode', 'Episodes']].map(([v, label]) => (
                <button key={v} className={mediaFilter === v ? 'on' : ''} aria-pressed={mediaFilter === v}
                  onClick={() => setMediaFilter(v)}>{label}</button>
              ))}
            </div>
            <div className="show-list stagger">
              {selected.shows
                .map((s, i) => ({ s, i }))
                .filter(({ s }) => mediaFilter === 'all' || mediaTypeOf(s) === mediaFilter)
                .map(({ s, i }) => (
                <div key={s.id} className="show-block">
                  <div className="show-row" draggable={canEdit}
                    onDragStart={() => { dragShowRef.current = i; }}
                    onDragOver={(e) => { if (canEdit) e.preventDefault(); }}
                    onDrop={(e) => { e.preventDefault(); moveShow(dragShowRef.current, i); dragShowRef.current = null; }}>
                    {canEdit && <span className="drag-grip" aria-hidden="true"><Icon d={I.grip} size={16} /></span>}
                    <span className="guide-num">{i + 1}</span>
                    {showPoster(s) && <img className="show-thumb" src={showPoster(s)} alt="" loading="lazy"
                      onError={(e) => { e.currentTarget.style.display = 'none'; }} />}
                    <span className="guide-name">{s.title}
                      {mediaBadge(s) && <span className="se-badge">{mediaBadge(s)}</span>}
                      {(s.autoFollowId || s.auto_follow_id) && <span className="se-badge auto-badge">Auto-sync</span>}
                      {s.category && s.category !== 'General' && <span className="se-badge">{s.category}</span>}
                      <small>
                        {s.scheduleTime ? `Daily at ${s.scheduleTime}` : 'No set time'}
                        {s.durationSec ? ` · ${Math.round(s.durationSec / 60)} min` : ''}
                      </small>
                    </span>
                    {canEdit && <>
                      <span className="reorder-btns">
                        <button type="button" className="icon-btn" aria-label={`Move ${s.title} up`}
                          disabled={i === 0} onClick={() => moveShow(i, i - 1)}><Icon d={I.chevU} size={15} /></button>
                        <button type="button" className="icon-btn" aria-label={`Move ${s.title} down`}
                          disabled={i === selected.shows.length - 1} onClick={() => moveShow(i, i + 1)}><Icon d={I.chevD} size={15} /></button>
                      </span>
                      <button className="btn btn-glass btn-sm" onClick={() => {
                        setEditingShow(editingShow === s.id ? null : s.id);
                        setEditShowForm({
                          title: s.title,
                          scheduleTime: s.scheduleTime || '',
                          durationMin: s.durationSec ? Math.round(s.durationSec / 60) : '',
                          category: s.category || 'General',
                          description: s.description || '',
                        });
                      }}>{editingShow === s.id ? 'Close' : 'Edit'}</button>
                      <button className="btn btn-danger-ghost btn-sm" onClick={act(async () => {
                        await api(`/api/shows/${s.id}`, { method: 'DELETE' });
                        await loadChannel(selected.channel.id);
                      })}>Delete</button>
                    </>}
                  </div>
                  {canEdit && editingShow === s.id && (
                    <form className="form inset show-edit" onSubmit={act(async () => {
                      await api(`/api/shows/${s.id}`, { method: 'PATCH', body: showPayload(editShowForm) });
                      setEditingShow(null);
                      await loadChannel(selected.channel.id);
                      setNotice('Show updated.');
                    })}>
                      <label>Show title<input value={editShowForm.title}
                        onChange={(e) => setEditShowForm({ ...editShowForm, title: e.target.value })} /></label>
                      <div className="form-grid">
                        <label>Daily start time<input type="time" value={editShowForm.scheduleTime}
                          onChange={(e) => setEditShowForm({ ...editShowForm, scheduleTime: e.target.value })} /></label>
                        <label>Duration (minutes)<input type="number" min="1" placeholder="e.g. 30" value={editShowForm.durationMin}
                          onChange={(e) => setEditShowForm({ ...editShowForm, durationMin: e.target.value })} /></label>
                      </div>
                      <div className="form-grid">
                        <CategorySelect value={editShowForm.category}
                          onChange={(v) => setEditShowForm({ ...editShowForm, category: v })} label="Show category" />
                        <label>Description<input placeholder="Shown in the guide" value={editShowForm.description || ''}
                          onChange={(e) => setEditShowForm({ ...editShowForm, description: e.target.value })} /></label>
                      </div>
                      <button className="btn btn-primary btn-sm">Save show</button>
                    </form>
                  )}
                </div>
              ))}
            </div>

            {canEdit && <>
              <form className="form inset" onSubmit={act(async () => {
                await api(`/api/channels/${selected.channel.id}/shows`, { method: 'POST', body: showPayload(showForm) });
                setShowForm({ title: '', youtubeUrl: '', scheduleTime: '', durationMin: '', category: 'General', description: '' });
                await loadChannel(selected.channel.id);
                setNotice('Show added to the channel.');
              })}>
                <h3>Add a show</h3>
                <label>Show title<input placeholder="e.g. Evening bhajans" value={showForm.title} onChange={(e) => setShowForm({ ...showForm, title: e.target.value })} /></label>
                <label>Video link<input placeholder="Paste a YouTube URL or video id" required value={showForm.youtubeUrl} onChange={(e) => setShowForm({ ...showForm, youtubeUrl: e.target.value })} /></label>
                <div className="form-grid">
                  <label>Daily start time (optional)<input type="time" value={showForm.scheduleTime}
                    onChange={(e) => setShowForm({ ...showForm, scheduleTime: e.target.value })} /></label>
                  <label>Duration minutes (optional)<input type="number" min="1" placeholder="e.g. 30" value={showForm.durationMin}
                    onChange={(e) => setShowForm({ ...showForm, durationMin: e.target.value })} /></label>
                </div>
                <div className="form-grid">
                  <CategorySelect value={showForm.category}
                    onChange={(v) => setShowForm({ ...showForm, category: v })} label="Show category" />
                  <label>Description<input placeholder="Shown in the guide" value={showForm.description}
                    onChange={(e) => setShowForm({ ...showForm, description: e.target.value })} /></label>
                </div>
                <button className="btn btn-primary full">Add show</button>
              </form>

            </>}

            </>}
            {!selectedViewOnly && studioTab === 'settings' && <>
            <h3>Members <span className="count-pill">{selected.members.length}</span></h3>
            <div className="show-list stagger">
              {selected.members.map((m) => (
                <div key={m.userId} className="show-row">
                  <span className="member-avatar">{(m.name || m.email || '?').slice(0, 1).toUpperCase()}</span>
                  <span className="guide-name">{m.name || m.email}<small>{m.email} · {m.role}</small></span>
                  {m.role !== 'owner' && myRole === 'owner' && <>
                    <select aria-label={`Role for ${m.email}`} value={m.role} onChange={(e) => act(async () => {
                      await api(`/api/channels/${selected.channel.id}/members/${m.userId}`, { method: 'PATCH', body: { role: e.target.value } });
                      await loadChannel(selected.channel.id);
                    })()}>
                      <option value="viewer">viewer</option>
                      <option value="remote">remote</option>
                      <option value="editor">editor</option>
                    </select>
                    <button className="btn btn-danger-ghost btn-sm" onClick={act(async () => {
                      await api(`/api/channels/${selected.channel.id}/members/${m.userId}`, { method: 'DELETE' });
                      await loadChannel(selected.channel.id);
                    })}>Remove</button>
                  </>}
                </div>
              ))}
            </div>
            <p className="muted small">viewer = watch · remote = watch + control playback · editor = edit shows · owner = everything</p>
            </>}
          </>}
        </section>
      </div>
      {studioTab === 'shows' && <YouTubeSearch channels={channels} selected={selected}
        onAdded={async (channelId) => {
          await loadChannels().catch(() => {});
          if (selected?.channel?.id === channelId) {
            await loadChannel(channelId, false).catch(() => {});
          }
        }} />}
      {studioTab === 'shows' && <CustomSourceForm channels={channels} selected={selected}
        onAdded={async (channelId) => {
          await loadChannels().catch(() => {});
          if (selected?.channel?.id === channelId) {
            await loadChannel(channelId, false).catch(() => {});
          }
        }} />}
      {studioTab === 'settings' && <ScreensaverSettings />}
    </main>
  );
}

/* ------------------------------------------------------------------ */
/* Profile, email verification, password reset, install banner         */
/* ------------------------------------------------------------------ */
const passwordStrength = (pw) => {
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (pw.length >= 12) score += 1;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score += 1;
  if (/\d/.test(pw)) score += 1;
  if (/[^A-Za-z0-9]/.test(pw)) score += 1;
  return { score, label: ['Too weak', 'Weak', 'Okay', 'Good', 'Strong', 'Excellent'][score] };
};
function StrengthMeter({ value }) {
  if (!value) return null;
  const { score, label } = passwordStrength(value);
  return (
    <span className="strength" aria-live="polite">
      <span className="strength-bar"><i style={{ width: `${(score / 5) * 100}%` }} data-score={score} /></span>
      <small>{label} password</small>
    </span>
  );
}

/* v11.4.0 Profile security: last login, device sessions, new-device
 * notices. "Log out everywhere" (below) revokes every token. */
function SecuritySessionsPanel() {
  const [data, setData] = useState(null);
  useEffect(() => { api('/api/profile/sessions').then(setData).catch(() => setData(null)); }, []);
  if (!data) return null;
  const fmt = (t) => (t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
  return (
    <section className="panel" aria-label="Security and sessions">
      <h2>Security &amp; sessions</h2>
      {(data.notices || []).slice(0, 3).map((n) => (
        <p key={n.id} className="security-notice" role="alert">{n.message} <small>({fmt(n.at)})</small></p>
      ))}
      <p className="muted small">
        Last sign-in: {fmt(data.lastLoginAt)}{data.lastDevice ? ` · ${data.lastDevice}` : ''}
        {data.lastIp ? ` · IP ${data.lastIp}` : ''}{data.lastCountry && data.lastCountry !== 'Unknown' ? ` · ${data.lastCountry}` : ''}
      </p>
      {(data.sessions || []).length > 0 && (
        <ul className="sessions-list">
          {data.sessions.map((sess, i) => (
            <li key={`${sess.firstSeenAt}-${i}`}>
              <strong>{sess.label}{sess.current ? ' · this device' : ''}</strong>
              <small>{sess.ip || 'IP hidden'}{sess.country ? ` · ${sess.country}` : ''} · last seen {fmt(sess.lastSeenAt)}</small>
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">See a device you do not recognise? Change your password below, then “Log out everywhere”.</p>
    </section>
  );
}

function Profile({ user, setUser, theme, onTheme }) {
  const navigate = useNavigate();
  const [captionsOn, setCaptionsOn] = useCaptions(user);
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState('');
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [emailForm, setEmailForm] = useState({ newEmail: '', password: '' });
  const [pwForm, setPwForm] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [deletePw, setDeletePw] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    if (user) { setName(user.name || ''); setAvatar(user.avatar_url || user.avatarUrl || ''); }
  }, [user?.id]); // eslint-disable-line
  if (!user) {
    return (
      <main className="page narrow center page-in">
        <div className="auth-wrap">
          <PosterCollage posters={DEMO_POSTERS} className="poster-collage--auth" />
          <div className="auth-card login-gate">
            <span className="logo-mark big"><Icon d={I.user} size={26} /></span>
            <h1>Your profile</h1>
            <p className="muted">Login to manage your account.</p>
            <ul className="gate-points"><li>Premium</li><li>Notifications</li><li>Your channels</li></ul>
            <div className="login-gate-actions">
              <Link className="btn btn-primary btn-lg full" to="/login?next=%2Fprofile">Login</Link>
              <Link className="btn btn-glass btn-lg full" to="/">Back to home</Link>
            </div>
          </div>
        </div>
      </main>
    );
  }
  const verified = user.email_verified ?? user.emailVerified;
  const run = (key, fn) => async (e) => {
    e?.preventDefault(); setError(null); setNotice(''); setBusy(key);
    try { await fn(); } catch (err) { setError(asErr(err)); } finally { setBusy(''); }
  };
  const resend = run('resend', async () => {
    const d = await api('/api/auth/resend-verification', { method: 'POST', body: {} });
    setNotice(d.emailSent === false
      ? 'Verification email could not be sent — email is not configured on the server yet. Please contact the admin.'
      : `Verification email sent to ${user.email}. Check your inbox.`);
  });
  const memberSince = user.created_at || user.createdAt;
  return (
    <main className="page narrow page-in profile-page">
      <div className="page-head section-head">
        <div>
          <p className="eyebrow"><Icon d={I.user} size={14} /> Account</p>
          <h1>Profile</h1>
        </div>
        <Avatar user={{ ...user, avatar_url: avatar }} size={64} />
      </div>
      <GatedNotice error={error} />
      {notice && <p className="notice banner" role="status">{notice}</p>}
      {!verified && (
        <div className="verify-banner" role="alert">
          <span><Icon d={I.mail} size={17} /> Your email is not verified yet — some
            features (like adding Store channels) need a verified email.</span>
          <button className="btn btn-primary btn-sm" disabled={busy === 'resend'} onClick={resend}>
            {busy === 'resend' ? 'Sending…' : 'Resend verification email'}
          </button>
        </div>
      )}

      <section className="panel">
        <h2>About you</h2>
        <p className="muted">
          {user.email}{' '}
          {verified
            ? <span className="verified-badge"><Icon d={I.check} size={13} /> Verified</span>
            : <span className="viewonly-badge">Not verified</span>}
          {user.isPremium && <> · <span className="verified-badge">Premium</span></>}
          {user.isUploader && <> · <span className="verified-badge">Uploader</span></>}
          {user.role && <> · {user.role}</>}
          {memberSince && <> · Member since {new Date(memberSince).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</>}
        </p>
        <form className="form" onSubmit={run('profile', async () => {
          const d = await api('/api/profile', { method: 'PATCH', body: { name, avatar_url: avatar || null } });
          if (d.user) setUser(d.user);
          setNotice('Profile saved.');
        })}>
          <ImageField label="Avatar" round value={avatar} fallbackName={name || user.email}
            setError={setError} onChange={setAvatar} />
          <label>Display name<input placeholder="Your name" autoComplete="name" value={name}
            onChange={(e) => setName(e.target.value)} /></label>
          <button className="btn btn-primary" disabled={busy === 'profile'}>
            {busy === 'profile' ? 'Saving…' : 'Save profile'}
          </button>
        </form>
        {theme && onTheme && (
          <div className="pair-panel remote-theme">
            <span className="guide-name">Theme
              <small>{ACCENT_LABELS[theme.accent] || theme.accent} · {theme.mode}</small>
            </span>
            <span className="theme-ctl" role="group" aria-label="Theme">
              <button className="icon-btn" aria-label={theme.mode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                onClick={() => onTheme({ ...theme, mode: theme.mode === 'dark' ? 'light' : 'dark' })}>
                <Icon d={theme.mode === 'dark' ? I.sun : I.moon} size={17} />
              </button>
              {ACCENTS.map((a) => (
                <button key={a} className={`accent-dot accent-${a} ${theme.accent === a ? 'on' : ''}`}
                  aria-label={`${ACCENT_LABELS[a]} accent`} title={ACCENT_LABELS[a]}
                  onClick={() => onTheme({ ...theme, accent: a })} />
              ))}
            </span>
          </div>
        )}
      </section>

      <PremiumPanel user={user} setUser={setUser} />
      <PinSettings user={user} setUser={setUser} />
      <TwoFactorSection user={user} setUser={setUser} />
      <SecuritySessionsPanel />
      <BackgroundPlayPanel user={user} />

      <section className="panel" aria-label="Playback">
        <h2>Playback</h2>
        <label className="pref-row">
          <span><span className="pref-label"><Icon d={I.cc} size={17} /> Captions</span>
            <small>Off by default on every screen — TV, phone and mini player.
              Turn on to show captions/subtitles where the video provides them.</small>
          </span>
          <span className="switch">
            <input type="checkbox" checked={captionsOn} aria-label="Captions"
              onChange={(e) => {
                setCaptionsOn(e.target.checked);
                if (user) setUser({ ...user, captionsEnabled: e.target.checked });
                setNotice(e.target.checked ? 'Captions on.' : 'Captions off.');
              }} />
            <i aria-hidden="true" />
          </span>
        </label>
        <div className="pref-row">
          <span><span className="pref-label">Subtitle language</span>
            <small>English, Hindi or Gujarati. Custom videos with a subtitle
              file are translated by Telnexa AI; YouTube uses its own
              caption track where available.</small>
          </span>
          <SubtitleLangPicker user={user} />
        </div>
      </section>

      <AccessibilityPanel />
      <BecomeUploader user={user} setUser={setUser} />
      <NotificationSettings />
      <AiHelp />

      <section className="panel">
        <h2>Change email</h2>
        <p className="muted small">You will need to verify the new address before gated features work again.</p>
        <form className="form" onSubmit={run('email', async () => {
          const d = await api('/api/profile/change-email', { method: 'POST', body: emailForm });
          if (d.user) setUser(d.user);
          setEmailForm({ newEmail: '', password: '' });
          setNotice('Email changed — check the new inbox for a verification link.');
        })}>
          <label>New email<input type="email" required autoComplete="email" placeholder="you@example.com"
            value={emailForm.newEmail} onChange={(e) => setEmailForm({ ...emailForm, newEmail: e.target.value })} /></label>
          <label>Current password<input type="password" required autoComplete="current-password"
            value={emailForm.password} onChange={(e) => setEmailForm({ ...emailForm, password: e.target.value })} /></label>
          <button className="btn btn-glass" disabled={busy === 'email'}>
            {busy === 'email' ? 'Changing…' : 'Change email'}
          </button>
        </form>
      </section>

      <section className="panel">
        <h2>Change password</h2>
        <form className="form" onSubmit={run('password', async () => {
          if (pwForm.newPassword !== pwForm.confirm) throw new Error('New passwords do not match.');
          const d = await api('/api/profile/change-password', {
            method: 'POST',
            body: { currentPassword: pwForm.currentPassword, newPassword: pwForm.newPassword },
          });
          if (d.token) { setToken(d.token); resetSocket(); }
          setPwForm({ currentPassword: '', newPassword: '', confirm: '' });
          setNotice('Password changed. Other devices have been signed out.');
        })}>
          <label>Current password<input type="password" required autoComplete="current-password"
            value={pwForm.currentPassword} onChange={(e) => setPwForm({ ...pwForm, currentPassword: e.target.value })} /></label>
          <label>New password<input type="password" required autoComplete="new-password"
            value={pwForm.newPassword} onChange={(e) => setPwForm({ ...pwForm, newPassword: e.target.value })} />
            <StrengthMeter value={pwForm.newPassword} />
          </label>
          <label>Confirm new password<input type="password" required autoComplete="new-password"
            value={pwForm.confirm} onChange={(e) => setPwForm({ ...pwForm, confirm: e.target.value })} /></label>
          <button className="btn btn-glass" disabled={busy === 'password'}>
            {busy === 'password' ? 'Changing…' : 'Change password'}
          </button>
        </form>
      </section>

      <section className="panel danger-zone">
        <h2>Sign out &amp; delete</h2>
        <div className="row">
          <button className="btn btn-glass" disabled={busy === 'logout-all'} onClick={run('logout-all', async () => {
            await api('/api/profile/logout-all', { method: 'POST', body: {} });
            setToken(''); setUser(null); resetSocket(); navigate('/login');
          })}>{busy === 'logout-all' ? 'Signing out…' : 'Log out everywhere'}</button>
        </div>
        <p className="muted small">“Log out everywhere” signs out every device, including this one.</p>
        {!confirmDelete ? (
          <button className="btn btn-danger-ghost" onClick={() => setConfirmDelete(true)}>Delete account…</button>
        ) : (
          <form className="form" onSubmit={run('delete', async () => {
            await api('/api/profile', { method: 'DELETE', body: { password: deletePw } });
            setToken(''); setUser(null); resetSocket(); navigate('/');
          })}>
            <p className="error">This permanently deletes your account, channels and TVs. It cannot be undone.</p>
            <label>Enter your password to confirm
              <input type="password" required autoComplete="current-password" value={deletePw}
                onChange={(e) => setDeletePw(e.target.value)} /></label>
            <div className="row">
              <button className="btn btn-danger-ghost" disabled={busy === 'delete'}>
                {busy === 'delete' ? 'Deleting…' : 'Permanently delete my account'}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => setConfirmDelete(false)}>Cancel</button>
            </div>
          </form>
        )}
      </section>
    </main>
  );
}

function VerifyEmail({ user, setUser }) {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [state, setState] = useState(token ? 'working' : 'missing');
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!token) return;
    api('/api/auth/verify-email', { method: 'POST', body: { token }, token: '' })
      .then(async (d) => {
        setState('done');
        if (d.user && getToken()) setUser(d.user);
        else if (getToken()) {
          const me = await api('/api/auth/me').catch(() => null);
          if (me?.user) setUser(me.user);
        }
      })
      .catch((e) => { setState('failed'); setError(asErr(e)); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  const resend = async () => {
    setError(null); setNotice('');
    try {
      const d = await api('/api/auth/resend-verification', { method: 'POST', body: {} });
      setNotice(d.emailSent === false
        ? 'Verification email could not be sent — email is not configured on the server yet. Please contact the admin.'
        : 'A new verification email is on its way.');
    } catch (e) { setError(asErr(e)); }
  };
  return (
    <main className="page narrow center page-in">
      <div className="auth-wrap">
        <PosterCollage posters={DEMO_POSTERS} className="poster-collage--auth" />
        <div className="auth-card">
          <span className="logo-mark big"><Icon d={I.mail} size={26} /></span>
          {state === 'working' && <><h1>Verifying your email…</h1><p className="muted">One moment.</p></>}
          {state === 'done' && (<>
            <h1>Email verified</h1>
            <p className="muted">All set — every Telnexa feature is now unlocked for your account.</p>
            <Link className="btn btn-primary btn-lg full" to={user ? '/remote' : '/login'}>
              {user ? 'Open remote' : 'Login'}
            </Link>
          </>)}
          {(state === 'failed' || state === 'missing') && (<>
            <h1>Verification link did not work</h1>
            <p className="muted">
              {state === 'missing'
                ? 'This page needs the link from your verification email.'
                : 'The link may have expired or already been used.'}
            </p>
            <GatedNotice error={error} />
            {notice && <p className="notice" role="status">{notice}</p>}
            {user
              ? <button className="btn btn-primary btn-lg full" onClick={resend}>Resend verification email</button>
              : <Link className="btn btn-primary btn-lg full" to="/login">Login to resend</Link>}
            <Link className="link" to="/profile">Go to Profile</Link>
          </>)}
        </div>
      </div>
    </main>
  );
}

function ForgotPassword() {
  const [turnstileToken, setTurnstileToken] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setError(null); setBusy(true);
    try {
      await api('/api/auth/forgot-password', { method: 'POST', body: { email, turnstileToken }, token: '' });
      setSent(true);
    } catch (err) { setError(asErr(err)); } finally { setBusy(false); }
  };
  return (
    <main className="page narrow center page-in">
      <div className="auth-wrap">
        <PosterCollage posters={DEMO_POSTERS} className="poster-collage--auth" />
        <div className="auth-card">
          <span className="logo-mark big"><Icon d={I.lock} size={26} /></span>
          <h1>Forgot your password?</h1>
          {sent ? (
            <>
              <p className="muted">If an account exists for <strong>{email}</strong>, a reset
                link is on its way. It expires soon — check your inbox (and spam).</p>
              <Link className="btn btn-primary btn-lg full" to="/login">Back to login</Link>
            </>
          ) : (
            <>
              <p className="muted">Enter your account email and we will send a reset link.</p>
              <form className="form" onSubmit={submit}>
                <label>Email<input type="email" required autoComplete="email" placeholder="you@example.com"
                  value={email} onChange={(e) => setEmail(e.target.value)} /></label>
                <TurnstileWidget onToken={setTurnstileToken} />
                <GatedNotice error={error} />
                <button className="btn btn-primary btn-lg full" disabled={busy}>
                  {busy ? 'Sending…' : 'Send reset link'}
                </button>
              </form>
              <Link className="link" to="/login">Back to login</Link>
            </>
          )}
        </div>
      </div>
    </main>
  );
}

function ResetPassword() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [form, setForm] = useState({ newPassword: '', confirm: '' });
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setError(null);
    if (form.newPassword !== form.confirm) { setError(new Error('Passwords do not match.')); return; }
    setBusy(true);
    try {
      await api('/api/auth/reset-password',
        { method: 'POST', body: { token, newPassword: form.newPassword }, token: '' });
      setDone(true);
    } catch (err) { setError(asErr(err)); } finally { setBusy(false); }
  };
  return (
    <main className="page narrow center page-in">
      <div className="auth-wrap">
        <PosterCollage posters={DEMO_POSTERS} className="poster-collage--auth" />
        <div className="auth-card">
          <span className="logo-mark big"><Icon d={I.lock} size={26} /></span>
          <h1>Choose a new password</h1>
          {done ? (
            <>
              <p className="muted">Password reset. Login with your new password.</p>
              <Link className="btn btn-primary btn-lg full" to="/login">Login</Link>
            </>
          ) : !token ? (
            <>
              <p className="muted">This page needs the reset link from your email.</p>
              <Link className="btn btn-primary btn-lg full" to="/forgot-password">Request a new link</Link>
            </>
          ) : (
            <form className="form" onSubmit={submit}>
              <label>New password<input type="password" required autoComplete="new-password"
                value={form.newPassword} onChange={(e) => setForm({ ...form, newPassword: e.target.value })} />
                <StrengthMeter value={form.newPassword} />
              </label>
              <label>Confirm new password<input type="password" required autoComplete="new-password"
                value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} /></label>
              <GatedNotice error={error} />
              <button className="btn btn-primary btn-lg full" disabled={busy}>
                {busy ? 'Resetting…' : 'Reset password'}
              </button>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}

/* App-wide unverified banner (dismissible per session). */
function UnverifiedBanner({ user }) {
  const { pathname } = useLocation();
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem('stb_verify_dismissed') === '1');
  const [notice, setNotice] = useState('');
  const verified = user?.email_verified ?? user?.emailVerified;
  if (!user || verified || dismissed || pathname === '/tv' || pathname === '/watch' || pathname === '/profile' || pathname === '/admin') return null;
  const resend = async () => {
    try {
      const d = await api('/api/auth/resend-verification', { method: 'POST', body: {} });
      setNotice(d.emailSent === false
        ? 'Email is not configured on the server yet — please contact the admin.'
        : 'Verification email sent — check your inbox.');
    } catch (e) { setNotice(e.message); }
  };
  return (
    <div className="verify-banner verify-banner--app" role="alert">
      <span><Icon d={I.mail} size={16} /> Verify your email to unlock Store channels and more.
        {notice && <strong> {notice}</strong>}</span>
      <span className="verify-banner-actions">
        <button className="btn btn-primary btn-sm" onClick={resend}>Resend</button>
        <Link className="btn btn-glass btn-sm" to="/profile">Profile</Link>
        <button className="icon-btn" aria-label="Dismiss for now" onClick={() => {
          sessionStorage.setItem('stb_verify_dismissed', '1'); setDismissed(true);
        }}><Icon d={I.x} size={15} /></button>
      </span>
    </div>
  );
}

/* Add-to-home-screen banner: phones in a browser only, never standalone. */
function InstallBanner({ isPhone, installPrompt, onInstall }) {
  const { pathname } = useLocation();
  const [dismissedAt, setDismissedAt] = useState(() => Number(localStorage.getItem('stb_install_dismissed') || 0));
  const [iosSheet, setIosSheet] = useState(false);
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const recentlyDismissed = dismissedAt && Date.now() - dismissedAt < 14 * 24 * 3600000;
  if (!isPhone || isStandalone() || recentlyDismissed || pathname === '/tv' || pathname === '/watch' || pathname === '/admin') return null;
  if (!installPrompt && !isIos) return null; // nothing actionable to offer
  const dismiss = () => {
    localStorage.setItem('stb_install_dismissed', String(Date.now()));
    setDismissedAt(Date.now());
  };
  return (
    <>
      <div className="install-banner" role="dialog" aria-label="Install Telnexa">
        <span className="logo-mark"><img src="/telnexa-icon.png" alt="" style={{ width: 24, height: 24, borderRadius: 6 }} /></span>
        <span className="install-banner-copy">
          <strong>Add Telnexa to Home Screen</strong>
          <small>Full-screen remote, one tap away.</small>
        </span>
        {installPrompt
          ? <button className="btn btn-primary btn-sm" onClick={onInstall}>Install</button>
          : <button className="btn btn-primary btn-sm" onClick={() => setIosSheet(true)}>How</button>}
        <button className="icon-btn" aria-label="Dismiss install banner" onClick={dismiss}>
          <Icon d={I.x} size={15} />
        </button>
      </div>
      {iosSheet && (
        <div className="sheet-backdrop" onClick={() => setIosSheet(false)}>
          <div className="ios-sheet" role="dialog" aria-label="Add to Home Screen instructions"
            onClick={(e) => e.stopPropagation()}>
            <h2>Add Telnexa to Home Screen</h2>
            <ol>
              <li>Tap the <strong>Share</strong> button in Safari’s toolbar.</li>
              <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
              <li>Tap <strong>Add</strong> — Telnexa now opens full-screen like an app.</li>
            </ol>
            <button className="btn btn-primary full" onClick={() => setIosSheet(false)}>Got it</button>
            <button className="link" onClick={() => { setIosSheet(false); dismiss(); }}>Don’t show again for a while</button>
          </div>
        </div>
      )}
    </>
  );
}

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return null;
}

/* App-style bottom navigation on phones (hidden in the TV player). */
function MobileBottomNav({ isPhone, user }) {
  const { pathname } = useLocation();
  if (!isPhone || pathname === '/tv' || pathname === '/watch' || pathname === '/admin') return null;
  const items = [
    ['/', 'Home', I.home],
    ['/guide', 'Guide', I.guide],
    ['/tv', 'TV', I.tv],
    ['/remote', 'Remote', I.remote],
    user?.isUploader ? ['/studio', 'Studio', I.sliders] : [user ? '/store' : '/login', user ? 'Store' : 'Login', user ? I.store : I.user],
  ];
  return (
    <nav className="bottom-nav" aria-label="Main">
      {items.map(([to, label, icon]) => (
        <NavLink key={to} to={to} end={to === '/'}
          className={({ isActive }) => `bottom-nav-item ${isActive ? 'on' : ''}`}
          onClick={() => haptic(10)}>
          <Icon d={icon} size={21} />
          <span>{label}</span>
        </NavLink>
      ))}
    </nav>
  );
}

/* v8: admin banners / maintenance notice + feature flags */
function AdminBanners({ user }) {
  const config = useGlobalConfig();
  const { pathname } = useLocation();
  if (!config || pathname === '/admin' || pathname === '/tv' || pathname === '/watch') return null;
  const isStaff = ['super_admin', 'admin', 'employee'].includes(user?.role);
  if (config.maintenance && !isStaff && pathname !== '/login') {
    return (
      <main className="page maintenance-page">
        <section className="card maintenance-card">
          <h1>Under maintenance</h1>
          <p>{config.settings?.maintenanceMessage || config.maintenanceMessage || 'Telnexa is being looked after right now. Please try again soon.'}</p>
          <Link className="btn" to="/login">Staff login</Link>
        </section>
      </main>
    );
  }
  if (config.settings?.home?.banners === false || !(config.banners || []).length) return null;
  return (
    <div className="admin-banners">
      {config.banners.map((b) => {
        const inner = (<>
          {b.mediaType === 'video' && b.mediaUrl
            ? <video src={b.mediaUrl} autoPlay muted loop playsInline />
            : (b.mediaUrl || b.imageUrl) && <img src={b.mediaUrl || b.imageUrl} alt="" />}
          <span><strong>{b.title}</strong>{b.text && <small>{b.text}</small>}
            {b.ctaLabel && <small className="admin-banner-cta">{b.ctaLabel} →</small>}</span>
        </>);
        const style = { background: b.bg, color: b.fg };
        return b.linkUrl
          ? <Link key={b.id} className={`admin-banner admin-banner--${b.kind}`} style={style} to={b.linkUrl}>{inner}</Link>
          : <div key={b.id} className={`admin-banner admin-banner--${b.kind}`} style={style}>{inner}</div>;
      })}
    </div>
  );
}

/* v10.2: database quota / unreachable maintenance screen. Polls health
 * (DB-free) and reloads itself when the database recovers. */
function DbDegradedScreen() {
  const [info, setInfo] = useState(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    const onDegraded = (e) => setInfo(e.detail || {});
    window.addEventListener('stb-db-degraded', onDegraded);
    // Also catch it on first load (health is DB-free and always answers).
    fetch(`${API_BASE}/api/health`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((h) => { if (h.degraded) setInfo({ code: h.db?.state === 'quota' ? 'db_quota' : 'db_unavailable' }); })
      .catch(() => {});
    return () => window.removeEventListener('stb-db-degraded', onDegraded);
  }, []);
  useEffect(() => {
    if (!info) return undefined;
    const t = setInterval(async () => {
      try {
        const h = await (await fetch(`${API_BASE}/api/health`, { cache: 'no-store' })).json();
        if (!h.degraded) window.location.reload();
      } catch { /* still down */ }
    }, 30000);
    return () => clearInterval(t);
  }, [info]);
  if (!info) return null;
  const quota = info.code === 'db_quota';
  const retry = async () => {
    setChecking(true);
    try {
      const h = await (await fetch(`${API_BASE}/api/health`, { cache: 'no-store' })).json();
      if (!h.degraded) { window.location.reload(); return; }
    } catch { /* ignore */ }
    setChecking(false);
  };
  return (
    <main className="page maintenance-page db-degraded-page">
      <section className="card maintenance-card">
        <h1>{quota ? 'Database limit reached' : 'Database temporarily unavailable'}</h1>
        <p>
          {quota
            ? 'Telnexa has hit its database quota for this month, so it is in maintenance mode. Your channels, shows and accounts are safe — nothing is deleted.'
            : 'Telnexa cannot reach its database right now. Your data is safe.'}
        </p>
        <p className="muted">
          This page checks every 30 seconds and reloads automatically when
          the database is back — no need to keep refreshing.
        </p>
        <button type="button" className="btn btn-primary" onClick={retry} disabled={checking}>
          {checking ? 'Checking…' : 'Check again now'}
        </button>
      </section>
    </main>
  );
}

function SiteFooter() {
  const settings = useGlobalSettings();
  const { pathname } = useLocation();
  if (['/tv', '/watch', '/admin'].includes(pathname)) return null;
  const name = settings.site.name || 'Telnexa';
  return (
    <footer className="site-footer v11-footer">
      <div className="v11-footer-brand">
        <Link to="/" className="logo" aria-label={`${name} home`}>
          <span className="logo-mark"><img src={settings.site.logoUrl || '/telnexa-icon.png'} alt="" width="26" height="26" style={{ objectFit: 'contain', borderRadius: 7 }} /></span>
          <span className="logo-word">{name}</span>
        </Link>
        <p>{settings.site.footerText || 'Your TV. Your channels. Your phone is the remote.'}</p>
        {settings.site.supportEmail && (
          <a href={`mailto:${settings.site.supportEmail}`}>{settings.site.supportEmail}</a>
        )}
      </div>
      <nav className="v11-footer-links" aria-label="Footer">
        <Link to="/guide">TV guide</Link>
        <Link to="/store">Channel store</Link>
        <Link to="/remote">Phone remote</Link>
        <Link to="/advertise">Advertise</Link>
        <Link to="/studio">Studio</Link>
        <Link to="/profile">Profile &amp; Premium</Link>
        <Link to="/versions">Versions</Link>
        <Link to="/terms">Terms &amp; Conditions</Link>
        <Link to="/privacy">Privacy Policy</Link>
        <Link to="/cookies">Cookies</Link>
      </nav>
      <p className="v11-footer-meta">© {new Date().getFullYear()} {name} · v11.4.9 · Made for the big screen and the phone in your hand.</p>
    </footer>
  );
}

function VerifyRoute() { const { token } = useParams(); return <VerifyPage token={token} />; }
function NotFound() {
  return (
    <main className="page narrow center page-in v11-404">
      <img src="/telnexa-icon.png" alt="" width="72" height="72" style={{ borderRadius: 18 }} />
      <p className="eyebrow">404 · Off air</p>
      <h1>This channel doesn’t exist</h1>
      <p className="muted">The page you asked for isn’t on Telnexa. Check the link, or jump back to what’s on now.</p>
      <div className="row v11-404-actions">
        <Link className="btn btn-primary btn-lg" to="/">Home</Link>
        <Link className="btn btn-glass btn-lg" to="/guide">TV guide</Link>
        <Link className="btn btn-glass btn-lg" to="/store">Channel store</Link>
      </div>
    </main>
  );
}

export default function App() {
  const settings = useGlobalSettings();
  const [user, setUser, authReady] = useUser();
  const [theme, setTheme] = useState(loadTheme);
  const [installPrompt, setInstallPrompt] = useState(null);
  const isPhone = useIsPhone();

  useEffect(() => { applyTheme(theme); applyAccessibility(); }, []); // eslint-disable-line
  // v10 wake-up: ping the backend instantly on load and whenever the
  // tab/app returns to the foreground, so a sleeping free server is
  // already waking while the shell renders.
  useEffect(() => {
    warmUpServer();
    const onVis = () => { if (document.visibilityState === 'visible') warmUpServer(); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onVis);
    };
  }, []);
  /* v8.1: admin default theme for visitors with no saved choice.
     A saved local choice or account theme (user pref) still wins. */
  useEffect(() => {
    try {
      if (!localStorage.getItem('stb_theme') && !user?.theme) {
        const t = {
          mode: settings.defaults.themeMode === 'light' ? 'light' : 'dark',
          accent: ACCENTS.includes(settings.defaults.accent) ? settings.defaults.accent : 'violet',
        };
        setTheme(t);
        document.documentElement.dataset.theme = t.mode;
        document.documentElement.dataset.accent = t.accent;
      }
    } catch { /* ignore */ }
  }, [settings.defaults.themeMode, settings.defaults.accent]); // eslint-disable-line
  /* Account theme wins on login / session restore */
  useEffect(() => {
    if (user?.theme && ACCENTS.includes(user.theme.accent)) {
      const t = { mode: user.theme.mode === 'light' ? 'light' : 'dark', accent: user.theme.accent };
      setTheme(t); applyTheme(t);
    }
  }, [user?.id]); // eslint-disable-line

  useEffect(() => {
    if (!user) return undefined;
    const beat = () => api('/api/presence', { method: 'POST', body: {} }).catch(() => {});
    beat();
    const t = setInterval(beat, 5 * 60000); // v10.2 saver: presence is in-memory, beat rarely
    return () => clearInterval(t);
  }, [user?.id]); // eslint-disable-line

  useEffect(() => {
    const onPrompt = (e) => { e.preventDefault(); setInstallPrompt(e); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);
  const onInstall = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => {});
    setInstallPrompt(null);
  };

  const onTheme = (t) => {
    setTheme(t); applyTheme(t);
    if (user) {
      api('/api/auth/theme', { method: 'PATCH', body: t })
        .then((d) => { if (d.user) setUser(d.user); })
        .catch(() => {});
    }
  };

  return (
    <>
      <a className="v11-skip" href="#main-content">Skip to content</a>
      <ScrollToTop />
      <TakeoverOverlay /><Nav user={user} setUser={setUser} theme={theme} onTheme={onTheme}
        installPrompt={installPrompt} onInstall={onInstall} isPhone={isPhone} />
      <DbDegradedScreen />
      <V111 user={user} />
      <AdminBanners user={user} />
      <UnverifiedBanner user={user} />
      <PushPromptBanner user={user} />
      <PullRefresh />
      {!authReady ? <PageSkeleton variant={window.location.pathname === '/login' ? 'login' : window.location.pathname === '/guide' ? 'guide' : window.location.pathname === '/studio' ? 'studio' : window.location.pathname === '/admin' ? 'admin' : window.location.pathname === '/profile' ? 'profile' : 'home'} label="Checking your login" /> : (
      <Routes>
        <Route path="/" element={<Home installPrompt={installPrompt} onInstall={onInstall} isPhone={isPhone} user={user} setUser={setUser} />} />
        <Route path="/login" element={<Login setUser={setUser} />} />
        <Route path="/profile" element={<Profile user={user} setUser={setUser} theme={theme} onTheme={onTheme} />} />
        <Route path="/verify-email" element={<VerifyEmail user={user} setUser={setUser} />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/tv" element={<Tv isPhone={isPhone} user={user} />} />
        <Route path="/watch" element={<MobileTv user={user} />} />
        <Route path="/remote" element={<Remote user={user} theme={theme} onTheme={onTheme} />} />
        <Route path="/guide" element={<GuidePage user={user} />} />
        <Route path="/search" element={<SearchPage user={user} />} />
        <Route path="/store" element={<Store user={user} />} />
        <Route path="/advertise" element={<PinGate user={user} label="Advertise"><AdvertisePage user={user} /></PinGate>} />
        <Route path="/studio" element={<PinGate user={user} label="Studio"><Studio user={user} setUser={setUser} /></PinGate>} />
        <Route path="/reminders" element={<RemindersPage user={user} />} />
        <Route path="/versions" element={<VersionsPage />} />
        <Route path="/verify/:token" element={<VerifyRoute />} />
        <Route path="/terms" element={<LegalPage kind="terms" />} />
        <Route path="/privacy" element={<LegalPage kind="privacy" />} />
        <Route path="/cookies" element={<LegalPage kind="cookies" />} />
        <Route path="/admin" element={<Suspense fallback={<PageSkeleton variant="admin" label="Loading admin" />}><AdminPanel user={user} /></Suspense>} />
        <Route path="/c/:code" element={<SharePage user={user} />} />
        <Route path="*" element={<NotFound />} />
      </Routes>)}
      <SiteFooter />
      <InstallBanner isPhone={isPhone} installPrompt={installPrompt} onInstall={onInstall} />
      <MiniPlayer user={user} />
      <VoiceAssistantFab user={user} />
      <WhatToWatchFab user={user} />
      <MobileBottomNav isPhone={isPhone} user={user} />
    </>
  );
}
