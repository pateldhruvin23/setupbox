import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from './api.js';
import ShareMenu from './ShareMenu.jsx';
import LogoOverlay from './LogoOverlay.jsx';
import {
  useSubtitleLang, SubtitleOverlay, applyYouTubeSubtitleLang, SUBTITLE_LANGS,
} from './AiV101.jsx';
import { useGlobalSettings } from './globalConfig.js';
import { AdPlayer, CricketCard, LiveScoreStrip, TakeoverOverlay, useBackgroundPlay, BackgroundPlayHelp, previewThumb, fmtSec, isPremiumUser, isAdFreeUser, adsOffUser, backgroundPlayEligible } from './V109.jsx';
import { mediaSeekTarget, restoreSoundAndPlay, effectiveSound, lockScreenPosition } from './backgroundPlay.js';
import { applyVolumeCommand, normalizeVolumeState, volumeLabel } from './volume.js';
import {
  useCaptions, applyCaptionsSoon, applyCaptionsToVideo,
  trackEvent, usePlaybackAnalytics,
} from './v6.js';
import {
  loadPrefs, savePrefs, toggleFavourite, pushRecentChannel, saveProgress,
  progressFor, haptic, defaultQuality, capQuality, setMiniPlayer,
} from './mobilePrefs.js';
import {
  MODE_LIVE, MODE_CATCHUP, modeFromSaved, isLiveMode, canSeek,
  liveProgrammeOf, liveOffsetSec, programmeDurationSec,
  liveProgrammeEnded, driftAction, startPositionSec,
} from './livePlayback.js';

/**
 * Mobile TV: personal viewing on this phone, in our own player UI.
 * Plays inline only (playsInline, no native controls, click shield) —
 * it never opens the phone's native video viewer. This is separate
 * from the paired television: nothing here changes the real TV's
 * playback state; the Remote still controls the television.
 *
 * v7.1: LIVE mode is just like TV — joining a channel starts at the
 * broadcast position, the bottom progress bar is display-only (no
 * seeking, no speed change, no restart), drift is corrected back to
 * the live edge, and resuming from pause jumps back to LIVE.
 * CATCH-UP mode (from the guide's Catch up / Watch from start, or
 * Continue watching) is personal on-demand viewing with a working
 * seek slider, clearly labelled CATCH-UP instead of LIVE.
 *
 * Landscape-first: portrait shows a rotate prompt; the button tries
 * fullscreen + screen.orientation.lock('landscape') (Android Chrome /
 * installed PWA). iOS Safari does not allow orientation lock, so there
 * the layout simply adapts once the phone is turned. Brightness is
 * in-app only (CSS filter) — browsers cannot change device brightness.
 */

const Icon = ({ d, size = 22 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d.split('|').map((p, i) => <path key={i} d={p} />)}
  </svg>
);
const I = {
  x: 'M6 6l12 12|M18 6L6 18',
  home: 'M3 11l9-8 9 8|M5 10v10h14V10',
  guide: 'M4 5h16v14H4z|M4 10h16|M9 10v9',
  remote: 'M8 2h8v20H8z|M12 18h.01',
  pip: 'M3 5h18v14H3z|M12 12h7v5h-7z',
  dots: 'M12 5h.01|M12 12h.01|M12 19h.01',
  play: 'M7 4l13 8-13 8z',
  pause: 'M7 4h4v16H7z|M13 4h4v16h-4z',
  prev: 'M18 5l-8 7 8 7z|M6 5v14',
  next: 'M6 5l8 7-8 7z|M18 5v14',
  lock: 'M6 11h12v10H6z|M9 11V7a3 3 0 0 1 6 0v4',
  unlock: 'M6 11h12v10H6z|M9 11V7a3 3 0 0 1 5.9-.7',
  vol: 'M4 9v6h4l5 4V5L8 9H4z|M16 9a4 4 0 0 1 0 6|M18.5 6.5a8 8 0 0 1 0 11',
  mute: 'M4 9v6h4l5 4V5L8 9H4z|M16 9l6 6|M22 9l-6 6',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z|M12 2v2|M12 20v2|M4.9 4.9l1.4 1.4|M17.7 17.7l1.4 1.4|M2 12h2|M20 12h2|M4.9 19.1l1.4-1.4|M17.7 6.3l1.4-1.4',
  expand: 'M8 3H3v5|M16 3h5v5|M8 21H3v-5|M16 21h5v-5',
  shrink: 'M8 3v5H3|M16 3v5h5|M8 21v-5H3|M16 21v-5h5',
  rotate: 'M21 12a9 9 0 1 1-3-6.7L21 8|M21 3v5h-5',
  restart: 'M3 12a9 9 0 1 0 3-6.7L3 8|M3 3v5h5',
  aspect: 'M3 6h18v12H3z|M7 10h10v4H7z',
  tv: 'M3 5h18v12H3z|M9 21h6',
  check: 'M4 12.5l5 5L20 6.5',
  heart: 'M12 20s-7-4.3-9.3-8.6C1 8 3 4.5 6.6 4.5c2 0 3.4 1.1 4.4 2.6l1 1.5 1-1.5c1-1.5 2.4-2.6 4.4-2.6C21 4.5 23 8 21.3 11.4 19 15.7 12 20 12 20z',
  moon: 'M20 13A8 8 0 1 1 11 4a6.5 6.5 0 0 0 9 9z',
  chevD: 'M5 9l7 7 7-7',
  back: 'M9 14L4 9l5-5|M4 9h10a6 6 0 0 1 0 12h-3',
  cc: 'M3 5h18v14H3z|M10.5 10.2a2.4 2.4 0 1 0 0 3.6|M17.5 10.2a2.4 2.4 0 1 0 0 3.6',
  share: 'M12 3v12|M7 8l5-5 5 5|M5 13v8h14v-8',
};

const QUALITY_MAP = { auto: 'default', 360: 'medium', 480: 'large', 720: 'hd720', 1080: 'hd1080' };
const sourceUrl = (sh) => sh?.source_url || sh?.sourceUrl || '';
const sourceType = (sh) => sh?.source_type || sh?.sourceType
  || (/\.(mp4|m4v)$/i.test(sourceUrl(sh).split(/[?#]/)[0]) ? 'mp4'
    : /\.webm$/i.test(sourceUrl(sh).split(/[?#]/)[0]) ? 'webm'
      : /\.m3u8$/i.test(sourceUrl(sh).split(/[?#]/)[0]) ? 'hls'
        : sourceUrl(sh) ? 'embed' : 'youtube');
const poster = (sh) => sh?.poster_url || sh?.posterUrl || sh?.thumbnail
  || (sh?.youtubeVideoId ? `https://i.ytimg.com/vi/${sh.youtubeVideoId}/hqdefault.jpg` : '');
const fmtTime = (sec) => {
  const t = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(t / 3600); const m = Math.floor((t % 3600) / 60); const s = t % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
};
const entryShow = (e) => e?.show || e || null;
const fmtClock = (iso) => (iso
  ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  : '');

let ytPromise = null;
function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (!ytPromise) {
    ytPromise = new Promise((resolve) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(window.YT); };
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(tag);
    });
  }
  return ytPromise;
}

export default function MobileTv({ user }) {
  const navigate = useNavigate();
  const rootRef = useRef(null);
  const ytMountRef = useRef(null);
  const ytPlayerRef = useRef(null);
  const videoRef = useRef(null);
  const playerBoxRef = useRef(null);
  const hlsRef = useRef(null);
  const hideTimer = useRef(null);
  const tapRef = useRef({ at: 0, x: 0 });
  const stateRef = useRef({});

  const [channels, setChannels] = useState([]);
  const [channelId, setChannelId] = useState('');
  const [showId, setShowId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [controlsOn, setControlsOn] = useState(true);
  const [locked, setLocked] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [more, setMore] = useState(false);
  // v10: per-device mobile volume (separate from TV volume), exact
  // integer %, remembered across visits and channel changes.
  const [volState, setVolState] = useState(() => {
    try {
      return normalizeVolumeState(JSON.parse(localStorage.getItem('stb_mobile_volume') || 'null')
        || { volume: 80, muted: false, prevVolume: 80 });
    } catch { return { volume: 80, muted: false, prevVolume: 80 }; }
  });
  const volume = volState.volume;
  const muted = volState.muted;
  const setVolumeState = useCallback((next) => {
    setVolState(next);
    try { localStorage.setItem('stb_mobile_volume', JSON.stringify(next)); } catch { /* ignore */ }
  }, []);
  const setVolume = useCallback((v) => {
    setVolState((cur) => {
      const next = applyVolumeCommand(cur, { type: 'volume', volume: v });
      try { localStorage.setItem('stb_mobile_volume', JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);
  const setMuted = useCallback((m) => {
    setVolState((cur) => {
      const want = typeof m === 'function' ? m(cur.muted) : m;
      const next = applyVolumeCommand(cur, { type: want ? 'mute' : 'unmute' });
      try { localStorage.setItem('stb_mobile_volume', JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);
  const [brightness, setBrightness] = useState(100);
  const [aspect, setAspect] = useState('fit'); // fit | fill
  const globalSettings = useGlobalSettings();
  const [quality, setQuality] = useState(() => defaultQuality());
  useEffect(() => {
    // Admin default quality / data saver apply only until the user
    // picks their own on this device (user pref > admin default).
    try {
      const prefs = loadPrefs();
      if (!prefs.qualityChosen && globalSettings.defaults.quality) {
        setQuality(prefs.dataSaver || globalSettings.defaults.dataSaver
          ? capQuality(globalSettings.defaults.quality, true)
          : globalSettings.defaults.quality);
      }
      if (!prefs.dataSaverChosen) setDataSaver(!!globalSettings.defaults.dataSaver);
    } catch { /* ignore */ }
  }, [globalSettings.defaults.quality, globalSettings.defaults.dataSaver]); // eslint-disable-line
  const [speed, setSpeed] = useState(1);
  const [pos, setPos] = useState(0);
  const [dur, setDur] = useState(0);
  const [toast, setToast] = useState('');
  const [portrait, setPortrait] = useState(() => window.innerHeight > window.innerWidth);
  const [watchAnyway, setWatchAnyway] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [banner, setBanner] = useState(null);
  const [ripple, setRipple] = useState(null);
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepLeft, setSleepLeft] = useState(0);
  const [dataSaver, setDataSaver] = useState(() => loadPrefs().dataSaver);
  const [favourites, setFavourites] = useState(() => loadPrefs().favourites);
  const [lastChannelId, setLastChannelId] = useState('');
  const [gestureHint, setGestureHint] = useState('');
  // v10.10 pre-roll sequencing: main video does not load/play behind
  // the ad. Premium starts instantly; free viewers finish/skip the ad
  // first, then playback joins the live edge / catch-up resume point.
  const premiumUser = isPremiumUser(user); const adFreeUser = isAdFreeUser(user); const adsOff = adsOffUser(user);
  const [adDone,setAdDone]=useState(false);
  const adGateOpen = adsOff || adDone;
  const adGateRef = useRef(false); adGateRef.current = adGateOpen; const [infoOn,setInfoOn]=useState(false); const [preview,setPreview]=useState(null); const midAdRef=useRef(false); const [midAd,setMidAd]=useState(false);
  const [mode, setMode] = useState(MODE_LIVE); // 'live' (like TV) | 'catchup' (seekable)
  const [pausedLive, setPausedLive] = useState(false);
  const [captionsOn, setCaptionsOn] = useCaptions(user); // OFF by default
  const captionsRef = useRef(false);
  captionsRef.current = captionsOn;
  // v10.1 subtitle language (off/en/hi/gu): YouTube track language
  // where YouTube allows + translated overlay for subtitle files.
  const [subtitleLang, setSubtitleLang] = useSubtitleLang(user);
  const subtitleRef = useRef('off');
  subtitleRef.current = subtitleLang;
  useEffect(() => {
    if (subtitleLang !== 'off') {
      applyYouTubeSubtitleLang(ytPlayerRef.current, subtitleLang);
      applyCaptionsToVideo(videoRef.current, false); // overlay replaces native track
    } else {
      applyCaptionsSoon(ytPlayerRef.current, captionsOn);
      applyCaptionsToVideo(videoRef.current, captionsOn);
    }
  }, [captionsOn, subtitleLang]);
  const stopRef = useRef(false);
  const resumeRef = useRef({});

  const channel = channels.find((c) => c.id === channelId) || channels[0] || null;
  const shows = channel?.shows || [];
  const showIndex = Math.max(0, shows.findIndex((s) => s.id === showId));
  const show = shows[showIndex] || shows[0] || null;
  const type = show ? sourceType(show) : 'youtube';
  const live = isLiveMode(mode);
  const liveProgramme = liveProgrammeOf(channel);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const channelsRef = useRef(channels);
  channelsRef.current = channels;
  const skewRef = useRef(0); // serverNow - clientNow, from the EPG payload
  const serverNowMs = useCallback(() => Date.now() + skewRef.current, []);
  stateRef.current = {
    channel, show, shows, showIndex, playing, volume, muted, prevVolume: volState.prevVolume, quality, speed,
    mode, liveProgramme, user,
  };
  usePlaybackAnalytics({ channelId: channel?.id, showId: show?.id, playing });

  const showToast = useCallback((msg) => {
    setToast(msg);
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => setToast(''), 2200);
  }, []);

  /* ----- data: personal line-up from the EPG (channels + shows) ----- */
  useEffect(() => {
    if (!user) { setLoading(false); return; }
    let cancelled = false;
    api('/api/epg').then((d) => {
      if (cancelled) return;
      if (d.serverNow) skewRef.current = new Date(d.serverNow).getTime() - Date.now();
      const list = (d.channels || []).filter((c) => (c.shows || []).length);
      setChannels(list);
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem('stb_phone_tv') || '{}'); } catch { /* ignore */ }
      const savedMode = modeFromSaved(saved);
      setMode(savedMode);
      for (const entry of loadPrefs().continueWatching) {
        if (entry.pos > 20) resumeRef.current[entry.showId] = entry.pos;
      }
      // Catch-up from the guide always starts from the beginning.
      if (saved.catchUp && saved.showId) delete resumeRef.current[saved.showId];
      const first = list.find((c) => c.id === saved.channelId) || list[0];
      if (first) {
        setChannelId(first.id);
        const liveShowId = liveProgrammeOf(first)?.showId;
        const pick = savedMode === MODE_CATCHUP
          ? (first.shows.find((s) => s.id === saved.showId) || first.shows[0])
          // Live: join whatever is broadcasting now, like a TV.
          : (first.shows.find((s) => s.id === liveShowId)
            || entryShow(first.schedule?.now) || first.shows[0]);
        if (pick) setShowId(pick.id);
      }
    }).catch((e) => { if (!cancelled) setError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [user]);

  useEffect(() => {
    if (channelId && showId) {
      localStorage.setItem('stb_phone_tv', JSON.stringify({
        channelId, showId, mode, catchUp: mode === MODE_CATCHUP,
      }));
    }
  }, [channelId, showId, mode]);
  const viewedRef = useRef('');
  useEffect(() => {
    if (channelId && viewedRef.current !== channelId) {
      viewedRef.current = channelId;
      trackEvent('channel_view', { channelId, showId });
    }
  }, [channelId]); // eslint-disable-line

  /* ----- orientation / fullscreen tracking ----- */
  useEffect(() => {
    const onResize = () => setPortrait(window.innerHeight > window.innerWidth);
    const onFs = () => setIsFullscreen(!!document.fullscreenElement);
    onResize();
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      document.removeEventListener('fullscreenchange', onFs);
      try { window.screen?.orientation?.unlock?.(); } catch { /* ignore */ }
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    };
  }, []);

  const goLandscape = useCallback(async () => {
    setWatchAnyway(true);
    try {
      if (!document.fullscreenElement) await rootRef.current?.requestFullscreen?.();
    } catch { /* iOS Safari: no element fullscreen for divs */ }
    try {
      await window.screen?.orientation?.lock?.('landscape');
    } catch { /* iOS Safari does not allow orientation lock */ }
  }, []);
  const toggleFullscreen = useCallback(async () => {
    if (document.fullscreenElement) {
      try { window.screen?.orientation?.unlock?.(); } catch { /* ignore */ }
      await document.exitFullscreen?.().catch(() => {});
    } else {
      await goLandscape();
    }
  }, [goLandscape]);

  /* ----- controls auto-hide ----- */
  const pokeControls = useCallback(() => {
    setControlsOn(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      if (!stateRef.current.playing) return;
      setControlsOn(false); setMore(false);
    }, 3500);
  }, []);
  useEffect(() => { pokeControls(); }, [pokeControls, playing, drawer, more, locked]);

  /* ----- player plumbing ----- */
  const applyVolume = useCallback(() => {
    const { volume: v, muted: m } = effectiveSound(stateRef.current);
    const yt = ytPlayerRef.current;
    try {
      if (yt?.setVolume) {
        yt.setVolume(v);
        if (m || v === 0) yt.mute(); else yt.unMute();
        const actual = yt.getVolume?.();
        if (typeof actual === 'number' && Math.abs(actual - v) > 1) yt.setVolume(v);
      }
    } catch { /* ignore */ }
    const video = videoRef.current;
    if (video) { video.volume = v / 100; video.muted = m || v === 0; }
  }, []);
  useEffect(() => { applyVolume(); }, [volume, muted, applyVolume, show?.id]);

  const play = useCallback(() => {
    /* v11.4.8: unMute + setVolume(saved, never 0 unless user muted)
       BEFORE playVideo — lock-screen/hide retries land here, and
       the old bare playVideo() could resume a muted player. */
    const { sound } = restoreSoundAndPlay({
      yt: ytPlayerRef.current, video: videoRef.current,
      volume: stateRef.current.volume, muted: stateRef.current.muted,
      prevVolume: stateRef.current.prevVolume,
    });
    if (sound.restored) setVolumeState({ volume: sound.volume, muted: false, prevVolume: sound.volume });
  }, [setVolumeState]);
  const pause = useCallback(() => {
    try { ytPlayerRef.current?.pauseVideo?.(); } catch { /* ignore */ }
    videoRef.current?.pause?.();
  }, []);
  /* Internal seek: used for live-edge sync and catch-up seeking.
     User-facing seek goes through userSeek/seekBy, blocked in LIVE. */
  const seekTo = useCallback((seconds) => {
    const target = Math.max(0, seconds);
    try { ytPlayerRef.current?.seekTo?.(target, true); } catch { /* ignore */ }
    if (videoRef.current) { try { videoRef.current.currentTime = target; } catch { /* ignore */ } }
    setPos(target);
  }, []);
  const liveEdgeSec = useCallback(() => {
    const prog = liveProgrammeOf(stateRef.current.channel);
    return prog ? liveOffsetSec(prog, serverNowMs()) : null;
  }, [serverNowMs]);
  const bgRef = useRef(null);
  const togglePlay = useCallback(() => {
    if (!stateRef.current.playing) bgRef.current?.arm?.(); /* inside tap: iOS session */
    if (stateRef.current.playing) {
      pause();
      if (isLiveMode(modeRef.current)) setPausedLive(true);
    } else {
      if (isLiveMode(modeRef.current)) {
        // Like a TV: resuming jumps straight back to the live edge.
        const edge = liveEdgeSec();
        if (edge !== null) seekTo(edge);
        setPausedLive(false);
        showToast('Back to LIVE');
      }
      play();
    }
    pokeControls();
  }, [pause, play, pokeControls, liveEdgeSec, seekTo, showToast]);
  /* v11.3.1 background play: lock-screen seek (live = back to edge,
     never seek back), live resync on resume, auto-PiP for custom
     MP4/HLS sources when the app hides. Ads never claim the session. */
  const bgSeek = useCallback((action, details = {}) => {
    const target = mediaSeekTarget({
      action, position: stateRef.current.pos || 0, duration: dur,
      seekOffset: details.seekOffset, seekTime: details.seekTime,
      live: isLiveMode(modeRef.current), liveEdge: liveEdgeSec(),
    });
    if (target === null) return;
    seekTo(target); play();
  }, [dur, seekTo, liveEdgeSec, play]);
  const bgResume = useCallback(() => {
    if (!isLiveMode(modeRef.current)) return;
    const edge = liveEdgeSec();
    if (edge !== null && Math.abs(edge - (stateRef.current.pos || 0)) > 8) seekTo(edge);
    setPausedLive(false);
  }, [liveEdgeSec, seekTo]);
  const bgHidden = useCallback(() => {
    const video = videoRef.current;
    try {
      if (video && !video.paused) {
        if (video.webkitSupportsPresentationMode?.('picture-in-picture')) {
          video.webkitSetPresentationMode('picture-in-picture'); return;
        }
        if (document.pictureInPictureEnabled && !document.pictureInPictureElement) {
          video.requestPictureInPicture?.().catch(() => {}); return;
        }
      }
      /* YouTube/embed: no PiP element — try document PiP on the player
         container where supported (Chrome desktop/Android). */
      const box = playerBoxRef.current;
      if (box && window.documentPictureInPicture?.requestWindow
        && !window.documentPictureInPicture.window) {
        window.documentPictureInPicture.requestWindow({ width: 420, height: 236 })
          .then((pipWin) => {
            const holder = document.createElement('div');
            holder.style.cssText = 'position:fixed;inset:0;background:#000';
            pipWin.document.body.style.margin = '0';
            pipWin.document.body.appendChild(holder);
            const iframe = box.querySelector('iframe');
            if (iframe) holder.appendChild(iframe);
            pipWin.addEventListener('pagehide', () => {
              if (iframe && box) box.appendChild(iframe);
            });
          }).catch(() => {});
      }
    } catch { /* auto-PiP is best-effort; playback continues without it */ }
  }, []);
  const stepChannelRef = useRef(null);
  const getPlayerState = useCallback(() => {
    try {
      const yt = ytPlayerRef.current;
      if (yt?.getPlayerState) {
        const st = yt.getPlayerState();
        const names = { '-1': 'unstarted', 0: 'ended', 1: 'playing', 2: 'paused', 3: 'buffering', 5: 'cued' };
        return { state: names[st] || `yt-${st}`, playing: st === 1,
          muted: yt.isMuted?.(), volume: yt.getVolume?.() };
      }
    } catch { /* ignore */ }
    const v = videoRef.current;
    if (v) return { state: v.paused ? 'paused' : 'playing', playing: !v.paused, muted: v.muted, volume: Math.round(v.volume * 100) };
    return { state: stateRef.current.playing ? 'playing' : 'paused', playing: !!stateRef.current.playing };
  }, []);
  const getPositionState = useCallback(() => {
    const prog = liveProgrammeOf(stateRef.current.channel);
    const isLive = isLiveMode(modeRef.current);
    return lockScreenPosition({
      live: isLive,
      liveElapsed: prog ? liveOffsetSec(prog, serverNowMs()) : stateRef.current.pos,
      liveTotal: prog ? (programmeDurationSec(prog) || dur) : dur,
      position: stateRef.current.pos, duration: dur,
      playbackRate: isLive ? 1 : stateRef.current.speed,
      playing: getPlayerState().playing,
    });
  }, [dur, serverNowMs, getPlayerState]);
  const bg = useBackgroundPlay({user,playing,pause,play,title:show?.title||channel?.name,artist:channel?.name,artwork:poster(show),
    position:live&&liveProgramme?liveOffsetSec(liveProgramme,serverNowMs()):pos,
    duration:live&&liveProgramme?(programmeDurationSec(liveProgramme)||dur):dur,
    playbackRate:live?1:speed,onSeek:bgSeek,live,
    onPrev:()=>stepChannelRef.current?.(-1),onNext:()=>stepChannelRef.current?.(1),
    muted,volume,getPlayerState,getPositionState,
    adActive:!adGateOpen||midAd,onResume:bgResume,onHidden:bgHidden});
  bgRef.current = bg;
  useEffect(()=>{if(!adsOff&&!live&&dur>600&&pos>dur/2&&!midAdRef.current){midAdRef.current=true;pause();setMidAd(true)}},[pos,dur,live]);
  useEffect(()=>{ if(!adGateOpen || midAd) pause(); },[adGateOpen,midAd,pause]);
  const userSeek = useCallback((seconds) => {
    if (!canSeek(modeRef.current)) {
      showToast('LIVE — you can\'t seek on a live channel');
      return;
    }
    seekTo(seconds);
  }, [seekTo, showToast]);
  const seekBy = useCallback((delta) => {
    if (!canSeek(modeRef.current)) {
      showToast('LIVE — you can\'t seek on a live channel');
      return;
    }
    seekTo((stateRef.current.pos ?? pos) + delta);
    showToast(delta > 0 ? `+${delta}s` : `${delta}s`);
  }, [pos, seekTo, showToast]);
  useEffect(() => { stateRef.current.pos = pos; }, [pos]);

  /* Where a freshly loaded show starts: live edge in LIVE mode,
     saved resume position in catch-up. */
  const startPositionFor = useCallback((showId) => startPositionSec({
    mode: modeRef.current,
    programme: liveProgrammeOf(stateRef.current.channel),
    showId,
    resumePos: resumeRef.current[showId] || 0,
    serverNowMs: serverNowMs(),
  }), [serverNowMs]);

  const stepShow = useCallback((delta) => {
    const { shows: list, showIndex: i } = stateRef.current;
    if (!list?.length) return;
    const next = list[(i + delta + list.length) % list.length];
    if (!isLiveMode(modeRef.current) && !adsOffUser(stateRef.current.user)) setAdDone(false);
    setShowId(next.id);
    showToast(next.title);
    pokeControls();
  }, [pokeControls, showToast]);

  const flashBanner = useCallback((c, sh) => {
    setBanner({ channel: c, show: sh, key: Date.now() });
    clearTimeout(flashBanner.timer);
    flashBanner.timer = setTimeout(() => setBanner(null), 2600);
  }, []);
  const selectChannel = (c) => {
    trackEvent('channel_view', { channelId: c.id, showId: entryShow(c.schedule?.now)?.id || c.shows?.[0]?.id });
    setLastChannelId((prev) => (channel && channel.id !== c.id ? channel.id : prev));
    pushRecentChannel(c.id);
    // Changing channel joins it LIVE at its broadcast position.
    setMode(MODE_LIVE);
    modeRef.current = MODE_LIVE;
    setPausedLive(false);
    setSpeed(1);
    setChannelId(c.id);
    if (!adsOff) setAdDone(false); // pre-roll before new channel (ad-free skips)
    const liveShowId = liveProgrammeOf(c)?.showId;
    const pick = c.shows.find((s) => s.id === liveShowId)
      || entryShow(c.schedule?.now) || c.shows[0];
    if (pick) setShowId(pick.id);
    flashBanner(c, pick);
    haptic(16);
  };
  const stepChannel = useCallback((delta) => {
    const list = channels;
    if (!list.length) return;
    const idx = Math.max(0, list.findIndex((c) => c.id === channel?.id));
    const next = list[(idx + delta + list.length) % list.length];
    selectChannel(next);
  }, [channels, channel]); // eslint-disable-line react-hooks/exhaustive-deps
  stepChannelRef.current = stepChannel;
  /* Centre prev/next: channel up/down in LIVE (like a TV remote),
     previous/next show in catch-up. */
  const stepCentre = useCallback((delta) => {
    if (isLiveMode(modeRef.current)) stepChannel(delta);
    else stepShow(delta);
  }, [stepChannel, stepShow]);
  /* Re-fetch the guide so LIVE follows the broadcast: new programme
     at boundaries, fresh server clock. In live mode, if the on-air
     show changed, switch to it (joined at its live position). */
  const refreshGuide = useCallback(async () => {
    try {
      const d = await api('/api/epg');
      if (d.serverNow) skewRef.current = new Date(d.serverNow).getTime() - Date.now();
      const list = (d.channels || []).filter((c) => (c.shows || []).length);
      if (!list.length) return;
      setChannels(list);
      if (isLiveMode(modeRef.current)) {
        const currentId = stateRef.current.channel?.id;
        const fresh = list.find((c) => c.id === currentId);
        const prog = liveProgrammeOf(fresh);
        if (fresh && prog?.showId && prog.showId !== stateRef.current.show?.id
          && fresh.shows.some((s) => s.id === prog.showId)) {
          setShowId(prog.showId);
          setPausedLive(false);
          flashBanner(fresh, fresh.shows.find((s) => s.id === prog.showId));
        }
      }
    } catch { /* keep playing; next refresh retries */ }
  }, [flashBanner]);
  const handleEnded = useCallback(() => {
    if (isLiveMode(modeRef.current)) {
      // Broadcast rolls on: join whatever is on now.
      refreshGuide();
    } else {
      stepShow(1);
    }
  }, [refreshGuide, stepShow]);
  const handleEndedRef = useRef(handleEnded);
  handleEndedRef.current = handleEnded;
  /* Catch-up -> back to the live broadcast of this channel. */
  const goLive = useCallback(() => {
    const ch = stateRef.current.channel;
    if (!ch) return;
    setMode(MODE_LIVE);
    modeRef.current = MODE_LIVE;
    setPausedLive(false);
    setSpeed(1);
    try { ytPlayerRef.current?.setPlaybackRate?.(1); } catch { /* ignore */ }
    if (videoRef.current) videoRef.current.playbackRate = 1;
    const prog = liveProgrammeOf(ch);
    if (prog?.showId && prog.showId !== stateRef.current.show?.id
      && ch.shows.some((s) => s.id === prog.showId)) {
      setShowId(prog.showId); // loader joins at the live edge
    } else if (prog) {
      seekTo(liveOffsetSec(prog, serverNowMs()));
    }
    play();
    showToast('LIVE');
  }, [play, seekTo, serverNowMs, showToast]);
  const goLastChannel = () => {
    const target = channels.find((c) => c.id === lastChannelId);
    if (target) selectChannel(target);
    else showToast('No previous channel yet');
  };

  /* YouTube player: created once, reused across shows. Inline only:
     controls=0, no fullscreen button, playsinline, click shield on top. */
  useEffect(() => {
    if (!adGateOpen) return undefined; // ad first — do not load main video
    if (type !== 'youtube' || !show?.youtubeVideoId) return undefined;
    let cancelled = false;
    loadYouTubeApi().then((YT) => {
      if (cancelled || !ytMountRef.current) return;
      if (ytPlayerRef.current?.loadVideoById) {
        if (subtitleRef.current !== 'off') applyYouTubeSubtitleLang(ytPlayerRef.current, subtitleRef.current);
        else applyCaptionsSoon(ytPlayerRef.current, captionsRef.current);
        ytPlayerRef.current.loadVideoById({
          videoId: show.youtubeVideoId,
          startSeconds: startPositionFor(show.id),
          suggestedQuality: QUALITY_MAP[stateRef.current.quality] || 'default',
        });
        return;
      }
      ytPlayerRef.current = new YT.Player(ytMountRef.current, {
        videoId: show.youtubeVideoId,
        playerVars: {
          autoplay: 1, controls: 0, modestbranding: 1, rel: 0, disablekb: 1,
          fs: 0, iv_load_policy: 3, cc_load_policy: 0, playsinline: 1,
          start: startPositionFor(show.id),
        },
        events: {
          onReady: (e) => {
            if (subtitleRef.current !== 'off') applyYouTubeSubtitleLang(e.target, subtitleRef.current);
            else applyCaptionsSoon(e.target, captionsRef.current);
            try {
              e.target.setPlaybackRate(isLiveMode(modeRef.current) ? 1 : (stateRef.current.speed || 1));
              const snd = effectiveSound(stateRef.current);
              if (snd.muted) e.target.mute(); else e.target.unMute();
              e.target.setVolume(snd.volume);
              e.target.playVideo();
            } catch { /* ignore */ }
          },
          onStateChange: (e) => {
            if (subtitleRef.current !== 'off') applyYouTubeSubtitleLang(e.target, subtitleRef.current);
            else applyCaptionsSoon(e.target, captionsRef.current);
            if (e.data === YT.PlayerState.PLAYING) setPlaying(true);
            if (e.data === YT.PlayerState.PAUSED) setPlaying(false);
            if (e.data === YT.PlayerState.ENDED) handleEndedRef.current();
          },
        },
      });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [type, show?.youtubeVideoId, stepShow, startPositionFor, adGateOpen]);

  /* HTML5 / HLS player. */
  useEffect(() => {
    if (!adGateOpen) return undefined; // ad first — no load/audio behind ad
    const video = videoRef.current;
    if (!video || !show || type === 'youtube' || type === 'embed') return undefined;
    const url = sourceUrl(show);
    let cancelled = false;
    const start = () => {
      if (cancelled) return;
      const startAt = startPositionFor(show.id);
      if (startAt > 0) {
        const applyStart = () => { try { video.currentTime = startAt; } catch { /* ignore */ } };
        if (video.readyState >= 1) applyStart();
        else video.addEventListener('loadedmetadata', applyStart, { once: true });
      }
      video.playbackRate = isLiveMode(modeRef.current) ? 1 : speed;
      video.play?.().catch(() => {});
    };
    if (type === 'hls' && !video.canPlayType('application/vnd.apple.mpegurl')) {
      import('hls.js').then(({ default: Hls }) => {
        if (cancelled) return;
        if (!Hls.isSupported()) { showToast('HLS playback is not supported in this browser.'); return; }
        hlsRef.current?.destroy();
        const hls = new Hls();
        hlsRef.current = hls;
        hls.loadSource(url);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, start);
      }).catch(() => showToast('HLS player failed to load.'));
    } else {
      video.src = url;
      video.load?.();
      start();
    }
    return () => {
      cancelled = true;
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };
  }, [type, show?.id, showToast, adGateOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Progress ticker */
  useEffect(() => {
    const timer = setInterval(() => {
      try {
        const yt = ytPlayerRef.current;
        if (type === 'youtube' && yt?.getCurrentTime) {
          setPos(yt.getCurrentTime() || 0);
          setDur(yt.getDuration() || show?.durationSec || 0);
          return;
        }
      } catch { /* ignore */ }
      const video = videoRef.current;
      if (video && type !== 'youtube' && type !== 'embed') {
        setPos(video.currentTime || 0);
        setDur(video.duration || show?.durationSec || 0);
      } else if (show?.durationSec) {
        setDur(show.durationSec);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [type, show?.id, show?.durationSec]);

  /* LIVE sync: keep playback on the broadcast edge. Every few
     seconds, correct drift beyond a small threshold and roll to
     the next programme at boundaries; refresh the guide regularly
     so the schedule (and server clock) stays current. */
  useEffect(() => {
    if (!user) return undefined;
    const driftTimer = setInterval(() => {
      if (!isLiveMode(modeRef.current)) return;
      const prog = liveProgrammeOf(stateRef.current.channel);
      if (!prog) return;
      if (liveProgrammeEnded(prog, serverNowMs())) { refreshGuide(); return; }
      if (prog.showId !== stateRef.current.show?.id) { refreshGuide(); return; }
      const action = driftAction({
        mode: modeRef.current,
        playing: stateRef.current.playing,
        actualPos: stateRef.current.pos || 0,
        expectedPos: liveOffsetSec(prog, serverNowMs()),
        controllable: sourceType(stateRef.current.show) !== 'embed',
      });
      if (action.type === 'seek') seekTo(action.to);
    }, 4000);
    const refreshTimer = setInterval(() => { if (!document.hidden) refreshGuide(); }, 60000);
    return () => { clearInterval(driftTimer); clearInterval(refreshTimer); };
  }, [user, refreshGuide, seekTo, serverNowMs]);

  /* Continue watching: save resume progress while watching.
     Catch-up only — live viewing has no resume position. */
  useEffect(() => {
    if (!show || !channel) return undefined;
    const timer = setInterval(() => {
      if (isLiveMode(modeRef.current)) return;
      const p = stateRef.current.pos || 0;
      if (p > 0) {
        resumeRef.current[show.id] = p;
        saveProgress({
          channelId: channel.id, showId: show.id, title: show.title,
          channelName: channel.name, poster: poster(show),
          pos: p, dur: dur || show.durationSec || 0,
        });
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [show?.id, channel?.id, dur]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Wake lock while watching (Android Chrome; iOS 16.4+ Safari). */
  useEffect(() => {
    if (!playing) return undefined;
    let lock = null; let released = false;
    const acquire = async () => {
      try { lock = await navigator.wakeLock?.request('screen'); } catch { /* unsupported */ }
    };
    acquire();
    const onVisible = () => { if (!released && document.visibilityState === 'visible') acquire(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      released = true;
      document.removeEventListener('visibilitychange', onVisible);
      lock?.release?.().catch(() => {});
    };
  }, [playing]);

  /* Sleep timer: fade volume/brightness in the last 10s, then pause. */
  useEffect(() => {
    if (!sleepMinutes) { setSleepLeft(0); return undefined; }
    const endsAt = Date.now() + sleepMinutes * 60000;
    setSleepLeft(sleepMinutes * 60);
    const baseVolume = volume; const baseBrightness = brightness;
    const timer = setInterval(() => {
      const left = Math.max(0, Math.round((endsAt - Date.now()) / 1000));
      setSleepLeft(left);
      if (left <= 10 && left > 0) {
        setVolume(Math.round(baseVolume * (left / 10)));
        setBrightness(Math.max(40, Math.round(baseBrightness * (0.5 + left / 20))));
      }
      if (left <= 0) {
        clearInterval(timer);
        pause();
        if (isLiveMode(modeRef.current)) setPausedLive(true);
        setSleepMinutes(0);
        setVolume(baseVolume); setBrightness(baseBrightness);
        showToast('Sleep timer: paused. Good night');
        haptic(40);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [sleepMinutes]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Leaving to browse keeps a floating mini-player (unless stopped). */
  useEffect(() => () => {
    const { channel: ch, show: sh, pos: p } = stateRef.current;
    if (!stopRef.current && ch && sh) {
      setMiniPlayer({ channelId: ch.id, showId: sh.id, pos: p || 0, mode: modeRef.current });
    }
  }, []);

  const applyQuality = (q) => {
    q = capQuality(q);
    setQuality(q);
    savePrefs({ qualityChosen: true });
    try {
      const yt = ytPlayerRef.current;
      if (yt?.setPlaybackQuality) yt.setPlaybackQuality(QUALITY_MAP[q] || 'default');
    } catch { /* YouTube may cap quality by connection */ }
    const hls = hlsRef.current;
    if (hls?.levels?.length) {
      if (q === 'auto') hls.currentLevel = -1;
      else {
        const idx = hls.levels.findIndex((l) => String(l.height) === q);
        if (idx >= 0) hls.currentLevel = idx;
      }
    }
    showToast(`Quality ${q === 'auto' ? 'Auto' : `${q}p`}`);
  };
  const applySpeed = (rate) => {
    if (!canSeek(modeRef.current)) { showToast('LIVE — speed is fixed on a live channel'); return; }
    setSpeed(rate);
    try { ytPlayerRef.current?.setPlaybackRate?.(rate); } catch { /* ignore */ }
    if (videoRef.current) videoRef.current.playbackRate = rate;
  };
  const togglePip = async () => {
    if(!backgroundPlayEligible(user)){showToast('Picture-in-picture is Premium — upgrade in Profile');return}
    const video = videoRef.current;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (video?.requestPictureInPicture) await video.requestPictureInPicture();
      else showToast('Picture-in-picture is not available for this source here.');
    } catch { showToast('Picture-in-picture is not available here.'); }
  };

  /* Gestures on the shield:
     - single tap: show/hide controls
     - double-tap left/right: -10s/+10s with ripple; centre: fit/fill
     - swipe up/down: channel +/- with banner
     - swipe on left/right edge: brightness / volume
     - long-press: 2x speed while held; pinch: fit/fill toggle */
  const gestureRef = useRef({ pointers: new Map(), start: null, longTimer: null, longActive: false, pinchDist: 0, pinched: false });
  const setSpeedHeld = (held) => {
    if (!canSeek(modeRef.current)) { setGestureHint(held ? 'LIVE' : ''); return; }
    const rate = held ? 2 : speed;
    try { ytPlayerRef.current?.setPlaybackRate?.(rate); } catch { /* ignore */ }
    if (videoRef.current) videoRef.current.playbackRate = rate;
    setGestureHint(held ? '2× speed' : '');
  };
  const onShieldPointerDown = (e) => {
    if (locked || drawer) return;
    const g = gestureRef.current;
    g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.pointers.size === 2) {
      const [a, b] = [...g.pointers.values()];
      g.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      g.pinched = false;
      clearTimeout(g.longTimer);
      return;
    }
    g.start = { x: e.clientX, y: e.clientY, at: Date.now(), volume, brightness };
    clearTimeout(g.longTimer);
    g.longTimer = setTimeout(() => {
      if (g.pointers.size === 1 && stateRef.current.playing) {
        g.longActive = true;
        setSpeedHeld(true);
        haptic(20);
      }
    }, 550);
  };
  const onShieldPointerMove = (e) => {
    const g = gestureRef.current;
    if (!g.pointers.has(e.pointerId)) return;
    g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.pointers.size === 2) {
      const [a, b] = [...g.pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (!g.pinched && Math.abs(dist - g.pinchDist) > 48) {
        g.pinched = true;
        setAspect((prev) => (prev === 'fit' ? 'fill' : 'fit'));
        showToast('Aspect toggled');
        haptic(16);
      }
      return;
    }
    if (!g.start || g.longActive) return;
    const dx = e.clientX - g.start.x;
    const dy = e.clientY - g.start.y;
    if (Math.abs(dx) + Math.abs(dy) > 14) clearTimeout(g.longTimer);
    const width = window.innerWidth || 1;
    // Edge swipes adjust brightness (left) / volume (right) live.
    if (g.start.x < width * 0.16 && Math.abs(dy) > 24) {
      const next = Math.max(40, Math.min(130, Math.round(g.start.brightness - dy / 2.2)));
      setBrightness(next);
      setGestureHint(`Brightness ${next}%`);
    } else if (g.start.x > width * 0.84 && Math.abs(dy) > 24) {
      const next = Math.max(0, Math.min(100, Math.round(g.start.volume - dy / 2.2))); // exact integer %
      setVolume(next); setMuted(next === 0);
      setGestureHint(`Volume ${next}%`);
    }
  };
  const onShieldPointerUp = (e) => {
    const g = gestureRef.current;
    g.pointers.delete(e.pointerId);
    clearTimeout(g.longTimer);
    if (g.longActive) {
      g.longActive = false;
      setSpeedHeld(false);
      g.start = null;
      return;
    }
    if (!g.start || locked || drawer) { g.start = null; return; }
    const dx = e.clientX - g.start.x;
    const dy = e.clientY - g.start.y;
    const dt = Date.now() - g.start.at;
    const width = window.innerWidth || 1;
    const edge = g.start.x < width * 0.16 || g.start.x > width * 0.84;
    g.start = null;
    setGestureHint('');
    if (edge && Math.abs(dy) > 24) { pokeControls(); return; }
    if (Math.abs(dy) > 64 && Math.abs(dy) > Math.abs(dx) * 1.4 && dt < 700) {
      stepChannel(dy < 0 ? 1 : -1); // swipe up = channel up
      pokeControls();
      return;
    }
    if (Math.abs(dx) > 24 || Math.abs(dy) > 24) return;
    // Tap / double-tap.
    const now = Date.now();
    if (now - tapRef.current.at < 320 && Math.abs(e.clientX - tapRef.current.x) < 90) {
      if (e.clientX < width * 0.4) {
        seekBy(-10); // blocked with a toast in LIVE mode
        if (canSeek(modeRef.current)) setRipple({ side: 'left', label: '-10s', key: now });
      } else if (e.clientX > width * 0.6) {
        seekBy(10);
        if (canSeek(modeRef.current)) setRipple({ side: 'right', label: '+10s', key: now });
      } else {
        setAspect((prev) => (prev === 'fit' ? 'fill' : 'fit'));
        showToast(aspect === 'fit' ? 'Fill screen' : 'Fit screen');
      }
      haptic(14);
      tapRef.current = { at: 0, x: 0 };
      pokeControls();
      return;
    }
    tapRef.current = { at: now, x: e.clientX };
    if (controlsOn) { setControlsOn(false); setMore(false); }
    else pokeControls();
  };

  if (!user) {
    return (
      <main className="page narrow center page-in">
        <div className="auth-card login-gate">
          <span className="logo-mark big"><Icon d={I.tv} size={26} /></span>
          <h1>Watch on this phone</h1>
          <p className="muted">Login to watch your channels right here on your phone, in landscape, with Telnexa controls.</p>
          <ul className="gate-points"><li>Live channels</li><li>Catch-up</li><li>Send to TV</li></ul>
          <div className="login-gate-actions">
            <Link className="btn btn-primary btn-lg full" to="/login?next=%2Ftv">Login</Link>
            <Link className="btn btn-glass btn-lg full" to="/guide">Open TV guide</Link>
          </div>
        </div>
      </main>
    );
  }

  /* Bottom bar values: in LIVE they describe the broadcast
     programme (elapsed / total, display-only); in catch-up they
     describe personal playback (seekable). */
  const liveElapsed = live && liveProgramme
    ? liveOffsetSec(liveProgramme, serverNowMs()) : pos;
  const liveTotal = live && liveProgramme
    ? (programmeDurationSec(liveProgramme) || dur) : dur;
  const barPos = live ? liveElapsed : pos;
  const barDur = live ? liveTotal : dur;
  const progress = barDur > 0 ? Math.min(100, (barPos / barDur) * 100) : 0;
  const showRotate = portrait && !watchAnyway;

  return (
    <main ref={rootRef} className={`mtv ${aspect === 'fill' ? 'mtv--fill' : ''} ${controlsOn && !locked ? 'mtv--controls' : ''}`}
      onClickCapture={(e) => { if (e.target.closest('button')) haptic(8); }}>
      <div ref={playerBoxRef} className="mtv-media" style={{ filter: `brightness(${brightness}%)` }}>
        {type === 'youtube' && show && (
          <div className="mtv-yt"><div ref={ytMountRef} /></div>
        )}
        {(type === 'mp4' || type === 'webm' || type === 'hls') && show && (
          <video ref={videoRef} className="mtv-video" playsInline autoPictureInPicture controls={false}
            poster={poster(show) || undefined}
            onLoadedMetadata={(e) => applyCaptionsToVideo(e.currentTarget, captionsRef.current)}
            onPlay={(e) => { setPlaying(true); applyCaptionsToVideo(e.currentTarget, captionsRef.current); }}
            onPause={() => setPlaying(false)}
            onEnded={() => handleEndedRef.current()} />
        )}
        {type === 'embed' && show && adGateOpen && (
          <iframe className="mtv-embed" title={show.title} src={sourceUrl(show)}
            allow="autoplay; encrypted-media" allowFullScreen={false} />
        )}
        {!show && !loading && (
          <div className="mtv-empty">
            <span className="logo-mark big"><Icon d={I.tv} size={26} /></span>
            <h1>No channels yet</h1>
            <p>Create a channel in Studio or add one from the Store, then watch it here.</p>
            <Link className="btn btn-primary" to="/studio">Open Studio</Link>
          </div>
        )}
        {loading && <div className="mtv-empty"><p>Loading your channels…</p></div>}
        {error && <div className="mtv-empty"><p>{error}</p></div>}
      </div>

      {/* Click shield: our UI only, never the native/YouTube controls. */}
      <button type="button" className="mtv-shield" aria-label={controlsOn ? 'Hide controls' : 'Show controls'}
        onPointerDown={onShieldPointerDown} onPointerMove={onShieldPointerMove}
        onPointerUp={onShieldPointerUp} onPointerCancel={onShieldPointerUp} onClick={()=>{if(live){setInfoOn(v=>!v);setTimeout(()=>setInfoOn(false),5000)}}} />
      {show && channel && <LogoOverlay channel={channel} />}
      {show && <SubtitleOverlay show={show} posSec={pos} lang={subtitleLang} />}
      {ripple && (
        <span key={ripple.key} className={`mtv-ripple mtv-ripple--${ripple.side}`}
          onAnimationEnd={() => setRipple(null)}>{ripple.label}</span>
      )}
      {gestureHint && <span className="mtv-gesture-hint">{gestureHint}</span>}
      {banner && (
        <div key={banner.key} className="mtv-banner" role="status">
          <strong>{banner.channel.channelNumber ?? ''} {banner.channel.name}</strong>
          <span>{banner.show?.title || ''}</span>
        </div>
      )}

      {!adsOff && !adDone && show && <AdPlayer placement="preroll" channelId={channel?.id} category={channel?.category} onDone={()=>{setAdDone(true); if(live){const edge=liveEdgeSec(); if(edge!==null) setTimeout(()=>seekTo(edge),350);} }} />}
      {!adsOff && midAd && <AdPlayer placement="midroll" channelId={channel?.id} category={channel?.category} onDone={()=>{setMidAd(false); play();}} />}
      {bg.notice}<TakeoverOverlay channelId={channel?.id} />
      {infoOn && live && channel && <div className="tv-info-banner" role="status">{channel.logoUrl&&<img src={channel.logoUrl} alt="" width="54" height="54"/>}<div><strong>{channel.channelNumber} · {channel.name} <span className="mtv-live-badge"><i/>LIVE</span></strong><div>Now: {show?.title} {liveProgramme?`${fmtClock(liveProgramme.startsAt)}–${fmtClock(liveProgramme.endsAt)}`:''}</div><div>Next: {entryShow(channel.schedule?.next)?.title||'—'}</div><div className="mtv-live-progress"><i style={{width:`${progress}%`}}/></div></div></div>}
      {toast && <div className="mtv-toast" role="status">{toast}</div>}
      {!playing && show && !showRotate && (
        <>
          <button type="button" className="mtv-bigplay"
            aria-label={live ? 'Play — return to LIVE' : 'Play'} onClick={togglePlay}>
            <Icon d={I.play} size={34} />
          </button>
          {live && pausedLive && (
            <p className="mtv-paused-live" role="status">
              Paused — tap play to return to LIVE
            </p>
          )}
        </>
      )}

      {locked ? (
        <button type="button" className="mtv-unlock" aria-label="Unlock controls"
          onClick={() => { setLocked(false); pokeControls(); }}>
          <Icon d={I.lock} size={20} />
        </button>
      ) : (
        <div className="mtv-ui" aria-hidden={!controlsOn}>
          <header className="mtv-top">
            <button type="button" className="mtv-iconbtn" aria-label="Minimise to mini player"
              onClick={() => { haptic(); navigate('/'); }}><Icon d={I.chevD} /></button>
            <div className="mtv-title">
              <strong>
                {channel?.channelNumber != null ? `${channel.channelNumber} · ` : ''}
                {channel?.name || 'Telnexa'}
                {live
                  ? <span className="mtv-live-badge"><i />LIVE</span>
                  : <span className="mtv-catchup-badge">CATCH-UP</span>}
              </strong>
              <span>
                {show?.title || ''}
                {live && liveProgramme
                  ? ` · ${fmtClock(liveProgramme.startsAt)}–${fmtClock(liveProgramme.endsAt)}`
                  : ' · Watching on this phone'}
              </span>
              <span className={`v11-bg-pill mtv-bg-pill ${bg.state.state}`} role="status"
                title={bg.state.detail}>{bg.state.active ? '● ' : ''}{bg.state.label}</span>
            </div>
            <span className="mtv-top-actions">
              <button type="button" className={`mtv-iconbtn ${channel && favourites.includes(channel.id) ? 'mtv-fav-on' : ''}`}
                aria-label="Favourite channel" aria-pressed={!!channel && favourites.includes(channel.id)}
                onClick={() => {
                  if (!channel) return;
                  const prefs = toggleFavourite(channel.id);
                  setFavourites(prefs.favourites);
                  haptic(16);
                  showToast(prefs.favourites.includes(channel.id) ? 'Added to favourites' : 'Removed from favourites');
                }}><Icon d={I.heart} /></button>
              <button type="button" className="mtv-iconbtn" aria-label="Channels and guide"
                onClick={() => { setDrawer(true); setMore(false); }}><Icon d={I.guide} /></button>
              <button type="button" className="mtv-iconbtn" aria-label="TV remote"
                onClick={() => navigate('/remote')}><Icon d={I.remote} /></button>
              <button type="button" className="mtv-iconbtn" aria-label="Picture in picture"
                onClick={togglePip}><Icon d={I.pip} /></button>
              <button type="button" className="mtv-iconbtn" aria-label="More options"
                aria-expanded={more} onClick={() => setMore((m) => !m)}><Icon d={I.dots} /></button>
            </span>
          </header>
          <div className="mtv-score-strip mtv-score-strip--top"><LiveScoreStrip surface="watch" /></div>

          {more && (
            <div className="mtv-more" role="menu" aria-label="More options">
              <div className="mtv-more-row"><span>Quality</span>
                <span className="mtv-chips">
                  {['auto', '360', '480', '720', '1080'].map((q) => (
                    <button key={q} type="button" className={quality === q ? 'on' : ''}
                      onClick={() => applyQuality(q)}>{q === 'auto' ? 'Auto' : `${q}p`}</button>
                  ))}
                </span>
              </div>
              {!live && (
                <>
                  <div className="mtv-more-row"><span>Speed</span>
                    <span className="mtv-chips">
                      {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
                        <button key={r} type="button" className={speed === r ? 'on' : ''}
                          onClick={() => applySpeed(r)}>{r}×</button>
                      ))}
                    </span>
                  </div>
                  <button type="button" className="mtv-more-item"
                    onClick={() => { seekTo(0); play(); setMore(false); showToast('Watching from the start'); }}>
                    <Icon d={I.restart} size={18} /> Watch from start
                  </button>
                  <button type="button" className="mtv-more-item"
                    onClick={() => { goLive(); setMore(false); }}>
                    <Icon d={I.tv} size={18} /> Watch live
                  </button>
                </>
              )}
              <button type="button" className="mtv-more-item"
                onClick={() => { setAspect(aspect === 'fit' ? 'fill' : 'fit'); }}>
                <Icon d={I.aspect} size={18} /> Aspect: {aspect === 'fit' ? 'Fit screen' : 'Fill screen'}
              </button>
              <div className="mtv-more-row"><span>Sleep timer{sleepLeft ? ` · ${Math.ceil(sleepLeft / 60)} min left` : ''}</span>
                <span className="mtv-chips">
                  {[0, 15, 30, 45, 60].map((m) => (
                    <button key={m} type="button" className={sleepMinutes === m ? 'on' : ''}
                      onClick={() => {
                        setSleepMinutes(m);
                        showToast(m ? `Sleep timer ${m} min` : 'Sleep timer off');
                        haptic(14);
                      }}>{m === 0 ? 'Off' : `${m}m`}</button>
                  ))}
                </span>
              </div>
              <button type="button" className="mtv-more-item"
                onClick={() => {
                  const next = !dataSaver;
                  setDataSaver(next);
                  savePrefs({ dataSaver: next, dataSaverChosen: true });
                  if (next) applyQuality('480');
                  showToast(next ? 'Data saver on — quality capped at 480p' : 'Data saver off');
                  haptic(14);
                }}>
                <Icon d={I.moon} size={18} /> Data saver: {dataSaver ? 'On (max 480p)' : 'Off'}
              </button>
              <button type="button" className="mtv-more-item" aria-pressed={captionsOn}
                onClick={() => {
                  const next = !captionsOn;
                  setCaptionsOn(next);
                  showToast(next ? 'Captions on' : 'Captions off');
                  haptic(14);
                }}>
                <Icon d={I.cc} size={18} /> Captions: {captionsOn ? 'On' : 'Off'}
              </button>
              <div className="mtv-more-row"><span>Subtitle language</span>
                <span className="mtv-chips">
                  {SUBTITLE_LANGS.map((l) => (
                    <button key={l.code} type="button" className={subtitleLang === l.code ? 'on' : ''}
                      onClick={() => {
                        setSubtitleLang(l.code);
                        if (l.code !== 'off') setCaptionsOn(true);
                        showToast(l.code === 'off' ? 'Subtitles off' : `Subtitles: ${l.label}`);
                        haptic(14);
                      }}>{l.label}</button>
                  ))}
                </span>
              </div>
              {channel && (
                <ShareMenu channel={channel} className="mtv-more-item" label="Share channel" />
              )}
              <button type="button" className="mtv-more-item" onClick={() => { goLastChannel(); setMore(false); }}>
                <Icon d={I.back} size={18} /> Last channel
              </button>
              <button type="button" className="mtv-more-item"
                onClick={() => { stopRef.current = true; setMiniPlayer(null); pause(); navigate('/'); }}>
                <Icon d={I.x} size={18} /> Stop watching
              </button>
              {bg.enabled && <button type="button" className="mtv-more-item"
                onClick={() => { bg.arm(); showToast('Background play armed — lock your phone, tap ▶ on lock screen if it pauses'); }}>
                🎧 Test background play</button>}
              <BackgroundPlayHelp compact />
              <p className="mtv-more-note">
                {live
                  ? 'LIVE, just like TV — seeking is off. Use Catch up in the guide to watch from the start. '
                  : 'Catch-up viewing — seek and speed are on. '}
                Premium: background/screen-off play + PiP. Free: pauses when screen off. Personal viewing on this phone — your television is not affected.
                Brightness here is in-app only.
                {type === 'embed' ? ' This embed source may limit seek/volume control.' : ''}
              </p>
            </div>
          )}

          <div className="mtv-centre">
            <button type="button" className="mtv-centre-btn"
              aria-label={live ? 'Previous channel' : 'Previous show'}
              onClick={() => stepCentre(-1)}><Icon d={I.prev} size={30} /></button>
            <button type="button" className="mtv-centre-btn mtv-centre-main"
              aria-label={playing ? 'Pause' : 'Play'} onClick={togglePlay}>
              <Icon d={playing ? I.pause : I.play} size={36} />
            </button>
            <button type="button" className="mtv-centre-btn"
              aria-label={live ? 'Next channel' : 'Next show'}
              onClick={() => stepCentre(1)}><Icon d={I.next} size={30} /></button>
          </div>

          <label className="mtv-slider mtv-slider--left" aria-label="Brightness">
            <Icon d={I.sun} size={18} />
            <input type="range" min="40" max="130" value={brightness}
              aria-label="In-app brightness"
              onChange={(e) => setBrightness(Number(e.target.value))} />
          </label>
          <label className="mtv-slider mtv-slider--right" aria-label="Volume">
            <button type="button" className="mtv-slider-mute"
              aria-label={muted ? 'Unmute' : 'Mute'}
              onClick={() => setMuted((m) => !m)}>
              <Icon d={muted || volume === 0 ? I.mute : I.vol} size={18} />
            </button>
            <input type="range" min="0" max="100" step="1" value={muted ? 0 : volume}
              aria-label="Volume"
              onChange={(e) => setVolume(Number(e.target.value))} />
            <span className="mtv-vol-label">{volumeLabel(volState)}</span>
          </label>

          <footer className="mtv-bottom">
            <button type="button" className="mtv-iconbtn" aria-label="Lock controls"
              onClick={() => { setLocked(true); setControlsOn(false); setMore(false); }}>
              <Icon d={I.lock} size={19} />
            </button>
            <span className="mtv-time">{fmtTime(barPos)}</span>
            {live ? (
              <span className="mtv-live-progress" role="progressbar"
                aria-label="Live programme progress (display only)"
                aria-valuemin={0} aria-valuemax={Math.max(1, Math.floor(barDur))}
                aria-valuenow={Math.min(Math.floor(barPos), Math.max(1, Math.floor(barDur)))}>
                <i style={{ width: `${progress}%` }} />
              </span>
            ) : (
              <input className="mtv-seek" type="range" min="0" max={Math.max(1, Math.floor(dur))}
                value={Math.min(Math.floor(pos), Math.max(1, Math.floor(dur)))}
                aria-label="Seek"
                style={{ '--fill': `${progress}%` }}
                onChange={(e) => userSeek(Number(e.target.value))}
                onPointerMove={(e)=>{const r=e.currentTarget.getBoundingClientRect();const sec=Math.max(0,Math.min(dur,(e.clientX-r.left)/r.width*dur));setPreview({sec,x:e.clientX-r.left})}}
                onPointerLeave={()=>setPreview(null)} onPointerUp={()=>setPreview(null)} />
            )}
            {preview&&!live&&<span className="mtv-preview-bubble" style={{left:preview.x+90}}>{previewThumb(show,preview.sec)&&<img src={previewThumb(show,preview.sec)} alt=""/>}{fmtSec(preview.sec)}</span>}
            <span className="mtv-time">
              {live
                ? (barDur ? `-${fmtTime(Math.max(0, barDur - barPos))}` : '--:--')
                : (dur ? fmtTime(dur) : '--:--')}
            </span>
            <button type="button" className="mtv-iconbtn"
              aria-label={aspect === 'fit' ? 'Fill screen' : 'Fit screen'}
              onClick={() => setAspect(aspect === 'fit' ? 'fill' : 'fit')}>
              <Icon d={I.aspect} size={19} />
            </button>
            <button type="button" className="mtv-iconbtn"
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Landscape fullscreen'}
              onClick={toggleFullscreen}>
              <Icon d={isFullscreen ? I.shrink : I.expand} size={19} />
            </button>
          </footer>
        </div>
      )}

      {drawer && (
        <div className="mtv-drawer-wrap">
          <button type="button" className="mtv-drawer-scrim" aria-label="Close channels"
            onClick={() => setDrawer(false)} />
          <aside className="mtv-drawer" aria-label="Channels and shows">
            <header>
              <strong>Channels</strong>
              <button type="button" className="mtv-iconbtn" aria-label="Close"
                onClick={() => setDrawer(false)}><Icon d={I.x} size={19} /></button>
            </header>
            <div className="mtv-drawer-list">
              {channels.map((c) => {
                const nowShow = entryShow(c.schedule?.now);
                const nextShow = entryShow(c.schedule?.next);
                return (
                  <div key={c.id} className={`mtv-chan ${c.id === channel?.id ? 'on' : ''}`}>
                    <button type="button" className="mtv-chan-main"
                      onClick={() => selectChannel(c)}>
                      <span className="mtv-chan-num">{c.channelNumber ?? '–'}</span>
                      {c.logoUrl
                        ? <img src={c.logoUrl} alt="" loading="lazy" />
                        : <span className="mtv-chan-logo">{(c.name || '?').slice(0, 1)}</span>}
                      <span className="mtv-chan-name">{c.name}
                        <small>{nowShow ? `Now: ${nowShow.title}` : `${c.shows.length} shows`}
                          {nextShow ? ` · Next: ${nextShow.title}` : ''}</small>
                      </span>
                      {c.id === channel?.id && <Icon d={I.check} size={17} />}
                      <span role="button" tabIndex={0}
                        className={`mtv-fav ${favourites.includes(c.id) ? 'on' : ''}`}
                        aria-label={`Favourite ${c.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setFavourites(toggleFavourite(c.id).favourites);
                          haptic(14);
                        }}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); setFavourites(toggleFavourite(c.id).favourites); } }}>
                        <Icon d={I.heart} size={17} />
                      </span>
                    </button>
                    {c.id === channel?.id && (
                      <div className="mtv-show-list">
                        {c.shows.map((s, i) => (
                          <button key={s.id} type="button"
                            className={`mtv-show ${s.id === show?.id ? 'on' : ''}`}
                            onClick={() => {
                              setMode(MODE_CATCHUP); modeRef.current = MODE_CATCHUP;
                              setPausedLive(false);
                              setShowId(s.id); setDrawer(false); pokeControls();
                              showToast('Catch-up — seek is on');
                            }}>
                            {poster(s) && <img src={poster(s)} alt="" loading="lazy" />}
                            <span>{i + 1}. {s.title}
                              <small>{s.scheduleTime ? `Daily ${s.scheduleTime}` : 'On demand'}
                                {s.durationSec ? ` · ${Math.round(s.durationSec / 60)} min` : ''}</small>
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
              {channels.length === 0 && !loading && (
                <p className="mtv-drawer-empty">No channels with shows yet. Add some in Studio.</p>
              )}
            </div>
          </aside>
        </div>
      )}

      {showRotate && (
        <div className="mtv-rotate" role="dialog" aria-label="Rotate your phone">
          <span className="mtv-rotate-icon"><Icon d={I.rotate} size={40} /></span>
          <h1>Rotate your phone</h1>
          <p>TV view is made for landscape — full-screen video with Telnexa controls, right here in the app.</p>
          <button type="button" className="btn btn-primary btn-lg" onClick={goLandscape}>
            Watch in landscape
          </button>
          <button type="button" className="mtv-rotate-anyway" onClick={() => setWatchAnyway(true)}>
            Watch in portrait anyway
          </button>
          <Link className="link" to="/remote">Use the TV remote instead</Link>
        </div>
      )}
    </main>
  );
}
