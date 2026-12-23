import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from './api.js';
import { getMiniPlayer, setMiniPlayer, saveProgress, haptic } from './mobilePrefs.js';
import {
  useCaptions, applyCaptionsSoon, applyCaptionsToVideo, usePlaybackAnalytics,
} from './v6.js';
import {
  MODE_CATCHUP, isLiveMode, liveProgrammeOf, liveOffsetSec,
  liveProgrammeEnded, driftAction,
} from './livePlayback.js';
import LogoOverlay from './LogoOverlay.jsx';

/**
 * Floating mini-player: leaving mobile TV to browse Guide/Home keeps
 * the show playing inline in our UI (never the phone's native viewer).
 * Draggable, tap to expand back to /tv, close to stop. Hidden on /tv
 * itself, where the full mobile player takes over.
 * v7.1: in LIVE mode the mini-player is locked like TV too — it
 * joins at the broadcast position, corrects drift to the live edge,
 * and resuming from pause jumps back to LIVE. Catch-up keeps its
 * saved position.
 */
const Icon = ({ d, size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d.split('|').map((p, i) => <path key={i} d={p} />)}
  </svg>
);
const sourceUrl = (sh) => sh?.source_url || sh?.sourceUrl || '';
const sourceType = (sh) => sh?.source_type || sh?.sourceType
  || (/\.(mp4|m4v|webm)$/i.test(sourceUrl(sh).split(/[?#]/)[0]) ? 'mp4'
    : /\.m3u8$/i.test(sourceUrl(sh).split(/[?#]/)[0]) ? 'hls'
      : sourceUrl(sh) ? 'embed' : 'youtube');
const poster = (sh) => sh?.poster_url || sh?.posterUrl || sh?.thumbnail
  || (sh?.youtubeVideoId ? `https://i.ytimg.com/vi/${sh.youtubeVideoId}/hqdefault.jpg` : '');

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

export default function MiniPlayer({ user }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [mini, setMini] = useState(() => getMiniPlayer());
  const [show, setShow] = useState(null);
  const [channel, setChannel] = useState(null);
  const [playing, setPlaying] = useState(true);
  const [pos, setPos] = useState({ x: null, y: null });
  const ytMountRef = useRef(null);
  const ytPlayerRef = useRef(null);
  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const dragRef = useRef(null);
  const progressRef = useRef(0);
  const skewRef = useRef(0);
  const liveProgRef = useRef(null);
  const mode = mini?.mode === MODE_CATCHUP ? MODE_CATCHUP : 'live';
  const live = isLiveMode(mode);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [captionsOn] = useCaptions(user); // OFF by default
  const captionsRef = useRef(false);
  captionsRef.current = captionsOn;
  useEffect(() => {
    applyCaptionsSoon(ytPlayerRef.current, captionsOn);
    applyCaptionsToVideo(videoRef.current, captionsOn);
  }, [captionsOn]);

  useEffect(() => {
    const onMini = (e) => setMini(e.detail || getMiniPlayer());
    window.addEventListener('stb-mini-player', onMini);
    return () => window.removeEventListener('stb-mini-player', onMini);
  }, []);

  const active = !!mini && pathname !== '/tv' && pathname !== '/watch' && pathname !== '/admin' && !!user;
  const type = show ? sourceType(show) : 'youtube';
  usePlaybackAnalytics({
    channelId: channel?.id || mini?.channelId,
    showId: active ? show?.id : undefined,
    playing: active && playing,
  });

  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    api('/api/epg').then((d) => {
      if (cancelled) return;
      if (d.serverNow) skewRef.current = new Date(d.serverNow).getTime() - Date.now();
      const ch = (d.channels || []).find((c) => c.id === mini.channelId);
      liveProgRef.current = liveProgrammeOf(ch);
      const liveShowId = isLiveMode(modeRef.current) ? liveProgRef.current?.showId : null;
      const sh = ch?.shows?.find((s) => s.id === (liveShowId || mini.showId))
        || ch?.shows?.find((s) => s.id === mini.showId) || ch?.shows?.[0];
      setChannel(ch || null);
      setShow(sh || null);
      if (!sh) setMiniPlayer(null);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [active, mini?.channelId, mini?.showId]);

  const startPos = () => {
    if (isLiveMode(modeRef.current) && liveProgRef.current
      && liveProgRef.current.showId === show?.id) {
      return liveOffsetSec(liveProgRef.current, Date.now() + skewRef.current);
    }
    return Math.floor(mini?.pos || 0);
  };

  /* YouTube inline mini player */
  useEffect(() => {
    if (!active || type !== 'youtube' || !show?.youtubeVideoId) return undefined;
    let cancelled = false;
    loadYouTubeApi().then((YT) => {
      if (cancelled || !ytMountRef.current) return;
      if (ytPlayerRef.current?.loadVideoById) {
        applyCaptionsSoon(ytPlayerRef.current, captionsRef.current);
        ytPlayerRef.current.loadVideoById({
          videoId: show.youtubeVideoId, startSeconds: startPos(),
        });
        return;
      }
      ytPlayerRef.current = new YT.Player(ytMountRef.current, {
        videoId: show.youtubeVideoId,
        playerVars: {
          autoplay: 1, controls: 0, modestbranding: 1, rel: 0, disablekb: 1,
          fs: 0, iv_load_policy: 3, cc_load_policy: 0, playsinline: 1, start: startPos(),
        },
        events: {
          onReady: (e) => {
            applyCaptionsSoon(e.target, captionsRef.current);
            try { e.target.playVideo(); } catch { /* ignore */ }
          },
          onStateChange: (e) => {
            applyCaptionsSoon(e.target, captionsRef.current);
            if (e.data === YT.PlayerState.PLAYING) setPlaying(true);
            if (e.data === YT.PlayerState.PAUSED) setPlaying(false);
          },
        },
      });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [active, type, show?.youtubeVideoId]); // eslint-disable-line react-hooks/exhaustive-deps

  /* HTML5 / HLS mini player */
  useEffect(() => {
    const video = videoRef.current;
    if (!active || !video || !show || type === 'youtube' || type === 'embed') return undefined;
    const url = sourceUrl(show);
    let cancelled = false;
    const start = () => {
      if (cancelled) return;
      try { const at = startPos(); if (at) video.currentTime = at; } catch { /* ignore */ }
      video.play?.().catch(() => {});
    };
    if (type === 'hls' && !video.canPlayType('application/vnd.apple.mpegurl')) {
      import('hls.js').then(({ default: Hls }) => {
        if (cancelled || !Hls.isSupported()) return;
        hlsRef.current?.destroy();
        const hls = new Hls();
        hlsRef.current = hls;
        hls.loadSource(url);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, start);
      }).catch(() => {});
    } else {
      video.src = url;
      video.load?.();
      start();
    }
    return () => { cancelled = true; hlsRef.current?.destroy(); hlsRef.current = null; };
  }, [active, type, show?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Keep continue-watching fresh while mini plays */
  useEffect(() => {
    if (!active || !show) return undefined;
    const timer = setInterval(() => {
      let p = 0; let dur = show.durationSec || 0;
      try {
        if (type === 'youtube' && ytPlayerRef.current?.getCurrentTime) {
          p = ytPlayerRef.current.getCurrentTime() || 0;
          dur = ytPlayerRef.current.getDuration() || dur;
        } else if (videoRef.current) {
          p = videoRef.current.currentTime || 0;
          dur = videoRef.current.duration || dur;
        }
      } catch { /* ignore */ }
      progressRef.current = p;
      if (isLiveMode(modeRef.current)) {
        // Locked to the broadcast: correct drift, roll at boundaries.
        const prog = liveProgRef.current;
        if (prog && liveProgrammeEnded(prog, Date.now() + skewRef.current)) {
          api('/api/epg').then((d) => {
            if (d.serverNow) skewRef.current = new Date(d.serverNow).getTime() - Date.now();
            const ch = (d.channels || []).find((c) => c.id === mini.channelId);
            liveProgRef.current = liveProgrammeOf(ch);
            const next = ch?.shows?.find((x) => x.id === liveProgRef.current?.showId);
            if (next && next.id !== show.id) { setChannel(ch); setShow(next); }
          }).catch(() => {});
        } else if (prog && prog.showId === show.id) {
          const action = driftAction({
            mode: modeRef.current, playing: true, actualPos: p,
            expectedPos: liveOffsetSec(prog, Date.now() + skewRef.current),
            controllable: type !== 'embed',
          });
          if (action.type === 'seek') {
            try { ytPlayerRef.current?.seekTo?.(action.to, true); } catch { /* ignore */ }
            if (videoRef.current) { try { videoRef.current.currentTime = action.to; } catch { /* ignore */ } }
          }
        }
        return;
      }
      if (p > 0) {
        saveProgress({
          channelId: channel?.id || mini.channelId, showId: show.id,
          title: show.title, channelName: channel?.name || '',
          poster: poster(show), pos: p, dur,
        });
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [active, type, show?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!active || !show) return null;

  const toggle = (e) => {
    e.stopPropagation();
    haptic();
    if (playing) {
      try { ytPlayerRef.current?.pauseVideo?.(); } catch { /* ignore */ }
      videoRef.current?.pause?.();
      setPlaying(false);
    } else {
      if (isLiveMode(modeRef.current) && liveProgRef.current
        && liveProgRef.current.showId === show?.id) {
        const edge = liveOffsetSec(liveProgRef.current, Date.now() + skewRef.current);
        try { ytPlayerRef.current?.seekTo?.(edge, true); } catch { /* ignore */ }
        if (videoRef.current) { try { videoRef.current.currentTime = edge; } catch { /* ignore */ } }
      }
      try { ytPlayerRef.current?.playVideo?.(); } catch { /* ignore */ }
      videoRef.current?.play?.().catch(() => {});
      setPlaying(true);
    }
  };
  const expand = () => {
    haptic();
    if (!isLiveMode(modeRef.current)) {
      saveProgress({
        channelId: channel?.id || mini.channelId, showId: show.id,
        title: show.title, channelName: channel?.name || '',
        poster: poster(show), pos: progressRef.current || mini.pos || 0,
        dur: show.durationSec || 0,
      });
    }
    try {
      localStorage.setItem('stb_phone_tv', JSON.stringify({
        channelId: channel?.id || mini.channelId, showId: show.id,
        mode: modeRef.current, catchUp: modeRef.current === MODE_CATCHUP,
      }));
    } catch { /* ignore */ }
    setMiniPlayer(null);
    navigate('/watch');
  };
  const close = (e) => {
    e.stopPropagation();
    haptic();
    try { ytPlayerRef.current?.stopVideo?.(); } catch { /* ignore */ }
    videoRef.current?.pause?.();
    setMiniPlayer(null);
  };
  const onPointerDown = (e) => {
    dragRef.current = {
      startX: e.clientX, startY: e.clientY,
      baseX: pos.x, baseY: pos.y, moved: false,
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX; const dy = e.clientY - d.startY;
    if (Math.abs(dx) + Math.abs(dy) > 8) d.moved = true;
    if (!d.moved) return;
    const w = 230; const h = 150;
    const baseX = d.baseX ?? (window.innerWidth - w - 12);
    const baseY = d.baseY ?? (window.innerHeight - h - 92);
    setPos({
      x: Math.max(6, Math.min(window.innerWidth - w - 6, baseX + dx)),
      y: Math.max(6, Math.min(window.innerHeight - h - 6, baseY + dy)),
    });
  };
  const onPointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (d && !d.moved) expand();
  };

  return (
    <div className="mini-player" role="region" aria-label="Mini player"
      style={pos.x != null ? { left: pos.x, top: pos.y, right: 'auto', bottom: 'auto' } : undefined}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
      <div className="mini-media">
        {type === 'youtube' && <div className="mini-yt"><div ref={ytMountRef} /></div>}
        {(type === 'mp4' || type === 'webm' || type === 'hls') && (
          <video ref={videoRef} playsInline controls={false} poster={poster(show) || undefined}
            onLoadedMetadata={(e) => applyCaptionsToVideo(e.currentTarget, captionsRef.current)}
            onPlay={(e) => { setPlaying(true); applyCaptionsToVideo(e.currentTarget, captionsRef.current); }}
            onPause={() => setPlaying(false)} />
        )}
        {type === 'embed' && (
          <iframe title={show.title} src={sourceUrl(show)} allow="autoplay; encrypted-media" />
        )}
        <span className="mini-shield" aria-hidden="true" />
        {channel && <LogoOverlay channel={channel} small />}
        {live
          ? <span className="mini-live-badge"><i />LIVE</span>
          : <span className="mini-catchup-badge">CATCH-UP</span>}
      </div>
      <div className="mini-bar">
        <button type="button" className="mini-btn" aria-label={playing ? 'Pause' : 'Play'}
          onPointerDown={(e) => e.stopPropagation()} onClick={toggle}>
          <Icon d={playing ? 'M7 4h4v16H7z|M13 4h4v16h-4z' : 'M7 4l13 8-13 8z'} size={16} />
        </button>
        <span className="mini-title">{show.title}<small>{channel?.name || ''}</small></span>
        <button type="button" className="mini-btn" aria-label="Close mini player"
          onPointerDown={(e) => e.stopPropagation()} onClick={close}>
          <Icon d="M6 6l12 12|M18 6L6 18" size={15} />
        </button>
      </div>
    </div>
  );
}
