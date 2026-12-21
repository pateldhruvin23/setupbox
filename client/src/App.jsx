import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api, getSocket, getToken, setToken } from './api.js';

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
  remote: 'M8 2h8v20H8z|M12 18h.01',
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
};

const useUser = () => {
  const [user, setUser] = useState(null);
  useEffect(() => {
    if (getToken()) api('/api/auth/me').then((d) => setUser(d.user)).catch(() => setToken(''));
  }, []);
  return [user, setUser];
};

function Nav({ user, setUser }) {
  const { pathname } = useLocation();
  if (pathname === '/tv') return null; // TV screen is pure player, no website chrome
  return (
    <header className="nav">
      <Link to="/" className="logo"><span className="logo-mark"><Icon d={I.tv} size={18} /></span>SetupBox</Link>
      <nav>
        <Link to="/tv" className={pathname === '/tv' ? 'active' : ''}>TV</Link>
        <Link to="/remote" className={pathname === '/remote' ? 'active' : ''}>Remote</Link>
        <Link to="/admin" className={pathname === '/admin' ? 'active' : ''}>Studio</Link>
        {user ? (
          <>
            <span className="nav-user">{user.email}</span>
            <button className="btn btn-ghost btn-sm" onClick={() => { setToken(''); setUser(null); }}>Log out</button>
          </>
        ) : <Link to="/login" className="btn btn-primary btn-sm">Login</Link>}
      </nav>
    </header>
  );
}

function Home() {
  return (
    <main className="page">
      <section className="hero">
        <div className="hero-glow" aria-hidden="true" />
        <p className="eyebrow"><Icon d={I.spark} size={14} /> Your own TV network</p>
        <h1>Your TV. Your channels.<br /><span className="grad">Your phone is the remote.</span></h1>
        <p className="hero-sub">
          Design channels and shows, open the player on any TV, and control it from your
          phone — like a real set-top box. Share a channel and it appears on their screen, live.
        </p>
        <div className="hero-cta">
          <Link className="btn btn-primary btn-lg" to="/tv"><Icon d={I.tv} /> Open on TV</Link>
          <Link className="btn btn-glass btn-lg" to="/remote"><Icon d={I.remote} /> Phone remote</Link>
        </div>
      </section>

      <div className="cards">
        <Link className="card" to="/tv">
          <span className="card-icon"><Icon d={I.tv} size={24} /></span>
          <h2>TV player</h2>
          <p>A clean, locked full-screen player. On the TV you can only change channel and volume — everything else happens from the phone.</p>
          <span className="card-link">Open player →</span>
        </Link>
        <Link className="card" to="/remote">
          <span className="card-icon"><Icon d={I.remote} size={24} /></span>
          <h2>Phone remote</h2>
          <p>A remote that looks and feels like the real thing. Pair with the code on the TV, then run the whole show from your pocket.</p>
          <span className="card-link">Open remote →</span>
        </Link>
        <Link className="card" to="/admin">
          <span className="card-icon"><Icon d={I.sliders} size={24} /></span>
          <h2>Channel studio</h2>
          <p>Create channels, add shows, share them with a code, and decide who can watch, edit or hold the remote.</p>
          <span className="card-link">Design channels →</span>
        </Link>
      </div>

      <section className="steps">
        <h2>Up and running in three steps</h2>
        <ol>
          <li><strong>Open /tv on the television</strong><span>A pairing code appears on screen.</span></li>
          <li><strong>Login on your phone → Remote</strong><span>Enter the pairing code once.</span></li>
          <li><strong>Pick a channel</strong><span>The TV starts playing. Change channels from the sofa.</span></li>
        </ol>
        <p className="muted center">Demo login (before you set up a database): demo@example.com / demo1234</p>
      </section>
    </main>
  );
}

function Login({ setUser }) {
  const [form, setForm] = useState({ email: '', password: '', name: '' });
  const [isRegister, setIsRegister] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const submit = async (e) => {
    e.preventDefault(); setError(''); setBusy(true);
    try {
      const d = await api(isRegister ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body: form });
      setToken(d.token); setUser(d.user); navigate('/remote');
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <main className="page narrow">
      <div className="auth-card">
        <span className="logo-mark big"><Icon d={I.tv} size={26} /></span>
        <h1>{isRegister ? 'Create your account' : 'Welcome back'}</h1>
        <p className="muted">{isRegister ? 'One account for your TV, phone remote and channels.' : 'Login to pick up the remote.'}</p>
        <form onSubmit={submit} className="form">
          {isRegister && <label>Name<input placeholder="Your name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>}
          <label>Email<input placeholder="you@example.com" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
          <label>Password<input placeholder="••••••••" type="password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
          {error && <p className="error">{error}</p>}
          <button className="btn btn-primary btn-lg full" disabled={busy}>{busy ? 'Please wait…' : isRegister ? 'Create account' : 'Login'}</button>
        </form>
        <button className="link" onClick={() => setIsRegister(!isRegister)}>
          {isRegister ? 'Already have an account? Login' : 'New here? Create an account'}
        </button>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ */
/* TV screen — custom locked player.                                   */
/* On-screen controls ONLY: volume, channel up/down, previous channel. */
/* No play/pause, no seek, no show picking, no video-site chrome.      */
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

function Tv() {
  const [state, setState] = useState(null); // { tv, playback, channel, shows }
  const [controlsOn, setControlsOn] = useState(true);
  const [osdOn, setOsdOn] = useState(false);
  const [soundOn, setSoundOn] = useState(false); // browsers require a tap before sound
  const [toast, setToast] = useState('');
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
  stateRef.current = state;
  soundRef.current = soundOn;

  const playback = state?.playback;
  const show = state?.shows?.find((s) => s.id === playback?.showId) || state?.shows?.[0];

  const showToast = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 4000);
  }, []);

  const wakeControls = useCallback(() => {
    setControlsOn(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setControlsOn(false), 3500);
  }, []);

  /* Join TV room, load current state */
  useEffect(() => {
    let cleanup = () => {};
    (async () => {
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
      socket.on('playback:change', onPlayback);
      socket.on('tv:claimed', onClaimed);
      cleanup = () => { socket.off('playback:change', onPlayback); socket.off('tv:claimed', onClaimed); };
    })();
    wakeControls();
    return () => cleanup();
  }, [wakeControls]);

  /* Apply playback state to the embedded player (programmatically only) */
  const applyToPlayer = useCallback(() => {
    const player = playerRef.current;
    const st = stateRef.current;
    if (!player || !playerReadyRef.current || !st) return;
    const pb = st.playback;
    const cur = st.shows?.find((s) => s.id === pb?.showId) || st.shows?.[0];
    if (!cur) return;
    try {
      if (currentVideoRef.current !== cur.youtubeVideoId) {
        currentVideoRef.current = cur.youtubeVideoId;
        if (pb?.playing) player.loadVideoById(cur.youtubeVideoId);
        else player.cueVideoById(cur.youtubeVideoId);
      } else if (pb?.playing) player.playVideo();
      else player.pauseVideo();
      player.setVolume(pb?.volume ?? 50);
      if (pb?.muted || !soundRef.current) player.mute(); else player.unMute();
    } catch { /* player not ready yet; onReady reapplies */ }
  }, []);

  /* Create the player once a show exists */
  useEffect(() => {
    if (!show || playerRef.current) return;
    let cancelled = false;
    loadYouTubeApi().then((YT) => {
      if (cancelled || playerRef.current || !mountRef.current) return;
      playerRef.current = new YT.Player(mountRef.current, {
        width: '100%', height: '100%',
        videoId: show.youtubeVideoId,
        playerVars: {
          autoplay: 1, controls: 0, modestbranding: 1, rel: 0, disablekb: 1,
          fs: 0, iv_load_policy: 3, playsinline: 1, mute: 1,
          origin: window.location.origin,
        },
        events: {
          onReady: () => { playerReadyRef.current = true; currentVideoRef.current = show.youtubeVideoId; applyToPlayer(); },
          onStateChange: (e) => {
            // Loop the current show like a broadcast channel; only the
            // phone remote can pause or pick something else.
            if (e.data === window.YT.PlayerState.ENDED && stateRef.current?.playback?.playing) {
              try { playerRef.current.seekTo(0); playerRef.current.playVideo(); } catch { /* ignore */ }
            }
          },
          onError: () => showToast('This show could not be played — pick another from your phone remote.'),
        },
      });
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!show]);

  useEffect(() => { applyToPlayer(); }, [state, soundOn, applyToPlayer]);

  /* Channel banner (OSD) whenever channel/show/volume changes */
  const osdKey = `${playback?.channelId}|${playback?.showId}|${playback?.volume}|${playback?.muted}|${playback?.playing}`;
  const firstOsd = useRef(true);
  useEffect(() => {
    if (!state?.channel) return;
    if (firstOsd.current) { firstOsd.current = false; }
    setOsdOn(true);
    clearTimeout(osdTimer.current);
    osdTimer.current = setTimeout(() => setOsdOn(false), 3200);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [osdKey]);

  /* The ONLY commands the TV screen can send */
  const command = useCallback((cmd) => {
    setSoundOn(true); // any interaction counts as the sound-unlock tap
    wakeControls();
    getSocket().emit('remote:command', { tvId: tvIdRef.current, command: cmd }, (ack) => {
      if (ack && !ack.ok) showToast(ack.error);
    });
  }, [wakeControls, showToast]);

  /* TV remote / keyboard keys */
  useEffect(() => {
    const onKey = (e) => {
      const map = {
        ArrowUp: { type: 'channelUp' }, ArrowDown: { type: 'channelDown' },
        ArrowRight: { type: 'volumeUp' }, ArrowLeft: { type: 'volumeDown' },
        Backspace: { type: 'previousChannel' }, Escape: { type: 'previousChannel' },
        b: { type: 'previousChannel' }, B: { type: 'previousChannel' },
      };
      if (map[e.key]) { e.preventDefault(); command(map[e.key]); }
      else wakeControls();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [command, wakeControls]);

  return (
    <main className="tv" onMouseMove={wakeControls} onTouchStart={wakeControls}>
      <div className="tv-player"><div ref={mountRef} /></div>

      {/* Click shield: taps can never pause/seek/open the video site.
          A tap only unlocks sound and wakes our controls. */}
      <button
        className="tv-shield" aria-label="Wake TV controls"
        onClick={() => { setSoundOn(true); wakeControls(); }}
      />

      {!show && (
        <div className="tv-idle">
          <div className="tv-idle-glow" aria-hidden="true" />
          <span className="logo-mark big"><Icon d={I.tv} size={30} /></span>
          <h1>SetupBox</h1>
          <p>Pair this TV from your phone</p>
          <div className="pairing">{state?.tv?.pairingCode || '······'}</div>
          <p className="tv-idle-sub">On your phone: login → Remote → enter this code.<br />Then choose a channel and press play.</p>
        </div>
      )}

      {show && playback && !playback.playing && (
        <div className="tv-paused">
          <span className="tv-paused-icon"><Icon d={I.pause} size={44} /></span>
          <h2>{state?.channel?.name}</h2>
          <p>{show.title}</p>
          <span className="tv-paused-note">Paused from remote — press play on your phone to continue</span>
        </div>
      )}

      {show && playback?.playing && !soundOn && (
        <button className="tv-sound-pill" onClick={() => { setSoundOn(true); wakeControls(); }}>
          <Icon d={I.mute} size={18} /> Tap for sound
        </button>
      )}

      {toast && <div className="tv-toast" role="status">{toast}</div>}

      {/* Channel banner */}
      <div className={`tv-osd ${osdOn && state?.channel ? 'on' : ''}`} aria-live="polite">
        <div className="tv-osd-badge">{(state?.channel?.name || '?').slice(0, 1).toUpperCase()}</div>
        <div className="tv-osd-main">
          <strong>{state?.channel?.name || 'No channel'}</strong>
          <span>{show?.title || 'Waiting for a channel…'}</span>
        </div>
        <div className="tv-osd-vol">
          <Icon d={playback?.muted ? I.mute : I.vol} size={18} />
          <div className="vol-bar"><i style={{ width: `${playback?.muted ? 0 : playback?.volume ?? 50}%` }} /></div>
          <span>{playback?.muted ? 'Muted' : playback?.volume ?? 50}</span>
        </div>
      </div>

      {/* Minimal on-TV controls: volume, channel, previous — nothing else */}
      <div className={`tv-controls ${controlsOn ? 'on' : ''}`}>
        <button onClick={() => command({ type: 'volumeDown' })} aria-label="Volume down"><Icon d={I.vol} size={18} />−</button>
        <span className="tv-controls-vol">{playback?.muted ? 'Muted' : playback?.volume ?? 50}</span>
        <button onClick={() => command({ type: 'volumeUp' })} aria-label="Volume up"><Icon d={I.vol} size={18} />+</button>
        <i className="tv-controls-sep" />
        <button onClick={() => command({ type: 'channelDown' })} aria-label="Channel down">CH−</button>
        <button onClick={() => command({ type: 'channelUp' })} aria-label="Channel up">CH+</button>
        <i className="tv-controls-sep" />
        <button onClick={() => command({ type: 'previousChannel' })} aria-label="Previous channel"><Icon d={I.back} size={18} /> Back</button>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ */
/* Phone remote — looks and feels like a real physical remote          */
/* ------------------------------------------------------------------ */
function Remote({ user }) {
  const [tvs, setTvs] = useState([]);
  const [tvId, setTvId] = useState(localStorage.getItem('stb_remote_tv') || '');
  const [channels, setChannels] = useState([]);
  const [now, setNow] = useState(null);
  const [pairingCode, setPairingCode] = useState('');
  const [guideOn, setGuideOn] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();

  const refresh = useCallback(async () => {
    const [t, c] = await Promise.all([api('/api/tvs'), api('/api/channels')]);
    setTvs(t.tvs); setChannels(c.channels);
    if (!tvId && t.tvs[0]) setTvId(t.tvs[0].id);
  }, [tvId]);

  useEffect(() => { if (user) refresh().catch((e) => setError(e.message)); }, [user, refresh]);

  useEffect(() => {
    if (!tvId) return;
    localStorage.setItem('stb_remote_tv', tvId);
    api(`/api/tvs/${tvId}/playback`).then(setNow).catch(() => {});
    const socket = getSocket();
    socket.emit('tv:join', tvId);
    const onPlayback = (p) => p?.tv?.id === tvId && setNow(p);
    socket.on('playback:change', onPlayback);
    return () => socket.off('playback:change', onPlayback);
  }, [tvId]);

  if (!user) {
    return (
      <main className="page narrow center">
        <div className="auth-card">
          <span className="logo-mark big"><Icon d={I.remote} size={26} /></span>
          <h1>Your remote is waiting</h1>
          <p className="muted">Login on this phone to control your TV.</p>
          <Link className="btn btn-primary btn-lg full" to="/login">Login</Link>
        </div>
      </main>
    );
  }

  const command = (cmd) => {
    setError('');
    navigator.vibrate?.(12);
    if (!tvId) { setError('Pair a TV first — enter the code shown on the TV screen.'); return; }
    getSocket().emit('remote:command', { tvId, command: cmd }, (ack) => {
      if (ack && !ack.ok) setError(ack.error);
    });
  };
  const claim = async (e) => {
    e.preventDefault(); setError('');
    try {
      const d = await api('/api/tvs/claim', { method: 'POST', body: { pairingCode } });
      setTvId(d.tv.id); setPairingCode(''); await refresh();
    } catch (err) { setError(err.message); }
  };
  const pressNumber = (n) => {
    const idx = n === 0 ? 9 : n - 1;
    const ch = channels[idx];
    if (ch) command({ type: 'selectChannel', channelId: ch.id });
    else setError(`No channel ${n} yet — you have ${channels.length} channel${channels.length === 1 ? '' : 's'}.`);
  };
  const stepShow = (dir) => {
    const shows = now?.shows || [];
    if (!shows.length) return;
    const idx = shows.findIndex((s) => s.id === now?.playback?.showId);
    const next = shows[(idx + dir + shows.length) % shows.length];
    command({ type: 'selectShow', showId: next.id });
  };

  const pb = now?.playback;
  const nowShow = now?.shows?.find((s) => s.id === pb?.showId);

  return (
    <main className="page remote-page">
      {error && <p className="error banner" role="alert">{error}</p>}

      <section className="pair-panel">
        <form onSubmit={claim} className="row">
          <input aria-label="TV pairing code" placeholder="TV pairing code (shown on TV)" value={pairingCode}
            onChange={(e) => setPairingCode(e.target.value.toUpperCase())} />
          <button className="btn btn-primary">Pair TV</button>
        </form>
        {tvs.length > 0 && (
          <select aria-label="Choose TV" value={tvId} onChange={(e) => setTvId(e.target.value)}>
            {tvs.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.pairingCode})</option>)}
          </select>
        )}
      </section>

      {/* -------- the remote -------- */}
      <div className="remote-body" role="group" aria-label="TV remote">
        <div className="remote-display">
          <span className="remote-display-dot" />
          <div>
            <strong>{now?.channel?.name || 'No channel selected'}</strong>
            <span>{nowShow?.title || 'Pick a channel from the guide'}</span>
          </div>
          <div className="remote-display-meta">
            <span>{pb?.playing ? '▶' : '❚❚'}</span>
            <span>{pb?.muted ? 'Muted' : `Vol ${pb?.volume ?? 50}`}</span>
          </div>
        </div>

        <div className="remote-row remote-row-top">
          <button className="rbtn rbtn-power" onClick={() => command({ type: 'toggleMute' })} aria-label="Mute / unmute">
            <Icon d={I.power} size={20} /><small>MUTE</small>
          </button>
          <span className="remote-brand">SETUPBOX</span>
          <button className="rbtn" onClick={() => navigate('/admin')} aria-label="Channel studio">
            <Icon d={I.sliders} size={20} /><small>STUDIO</small>
          </button>
        </div>

        <div className="remote-row">
          <button className="rbtn" onClick={() => navigate('/')}><Icon d={I.home} size={19} /><small>HOME</small></button>
          <button className="rbtn" onClick={() => setGuideOn(!guideOn)} aria-expanded={guideOn}><Icon d={I.guide} size={19} /><small>GUIDE</small></button>
          <button className="rbtn" onClick={() => command({ type: 'previousChannel' })}><Icon d={I.back} size={19} /><small>BACK</small></button>
        </div>

        <div className="remote-middle">
          <div className="rocker" aria-label="Volume">
            <button onClick={() => command({ type: 'volumeUp' })} aria-label="Volume up">+</button>
            <span>VOL</span>
            <button onClick={() => command({ type: 'volumeDown' })} aria-label="Volume down">−</button>
          </div>

          <div className="dpad" aria-label="Navigation pad">
            <button className="dpad-btn dpad-up" onClick={() => command({ type: 'channelUp' })} aria-label="Channel up"><Icon d={I.chevU} /></button>
            <button className="dpad-btn dpad-left" onClick={() => command({ type: 'volumeDown' })} aria-label="Volume down"><Icon d={I.chevL} /></button>
            <button className="dpad-ok" onClick={() => command({ type: 'togglePlay' })} aria-label="Play or pause">
              {pb?.playing ? <Icon d={I.pause} size={22} /> : <Icon d={I.play} size={22} />}
              <small>{pb?.playing ? 'PAUSE' : 'PLAY'}</small>
            </button>
            <button className="dpad-btn dpad-right" onClick={() => command({ type: 'volumeUp' })} aria-label="Volume up"><Icon d={I.chevR} /></button>
            <button className="dpad-btn dpad-down" onClick={() => command({ type: 'channelDown' })} aria-label="Channel down"><Icon d={I.chevD} /></button>
          </div>

          <div className="rocker" aria-label="Channel">
            <button onClick={() => command({ type: 'channelUp' })} aria-label="Channel up">+</button>
            <span>CH</span>
            <button onClick={() => command({ type: 'channelDown' })} aria-label="Channel down">−</button>
          </div>
        </div>

        <div className="remote-row">
          <button className="rbtn" onClick={() => stepShow(-1)} aria-label="Previous show"><Icon d={I.prev} size={19} /><small>SHOW</small></button>
          <button className="rbtn rbtn-wide" onClick={() => command({ type: 'togglePlay' })}>
            {pb?.playing ? <Icon d={I.pause} size={19} /> : <Icon d={I.play} size={19} />}
            <small>{pb?.playing ? 'PAUSE' : 'PLAY'}</small>
          </button>
          <button className="rbtn" onClick={() => stepShow(1)} aria-label="Next show"><Icon d={I.next} size={19} /><small>SHOW</small></button>
        </div>

        <div className="numpad" aria-label="Channel number pad">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
            <button key={n} onClick={() => pressNumber(n)} aria-label={`Channel ${n}`}>{n}</button>
          ))}
          <button onClick={() => command({ type: 'toggleMute' })} aria-label="Mute"><Icon d={pb?.muted ? I.mute : I.vol} size={18} /></button>
          <button onClick={() => pressNumber(0)} aria-label="Channel 10">0</button>
          <button onClick={() => command({ type: 'previousChannel' })} aria-label="Previous channel"><Icon d={I.back} size={18} /></button>
        </div>
      </div>

      {/* -------- channel guide -------- */}
      {guideOn && (
        <section className="guide">
          <h2>Channel guide</h2>
          {channels.length === 0 && <p className="muted">No channels yet — create one in <Link to="/admin">Studio</Link>.</p>}
          <div className="guide-list">
            {channels.map((c, i) => (
              <button key={c.id} className={`guide-item ${pb?.channelId === c.id ? 'active' : ''}`}
                onClick={() => command({ type: 'selectChannel', channelId: c.id })}>
                <span className="guide-num">{i + 1}</span>
                <span className="guide-name">{c.name}<small>{c.description || c.myRole}</small></span>
                {pb?.channelId === c.id && <span className="live-pill">ON AIR</span>}
              </button>
            ))}
          </div>
          {now?.shows?.length > 0 && <>
            <h3>Shows on {now.channel?.name}</h3>
            <div className="guide-list">
              {now.shows.map((s) => (
                <button key={s.id} className={`guide-item ${pb?.showId === s.id ? 'active' : ''}`}
                  onClick={() => command({ type: 'selectShow', showId: s.id })}>
                  <span className="guide-num"><Icon d={I.play} size={14} /></span>
                  <span className="guide-name">{s.title}</span>
                  {pb?.showId === s.id && <span className="live-pill">PLAYING</span>}
                </button>
              ))}
            </div>
          </>}
        </section>
      )}
    </main>
  );
}

/* ------------------------------------------------------------------ */
/* Studio (admin): channels, shows, sharing                            */
/* ------------------------------------------------------------------ */
function Admin({ user }) {
  const [channels, setChannels] = useState([]);
  const [selected, setSelected] = useState(null);
  const [channelForm, setChannelForm] = useState({ name: '', description: '' });
  const [editForm, setEditForm] = useState({ name: '', description: '' });
  const [showForm, setShowForm] = useState({ title: '', youtubeUrl: '' });
  const [joinCode, setJoinCode] = useState('');
  const [search, setSearch] = useState('');
  const [results, setResults] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [params] = useSearchParams();

  const loadChannels = useCallback(async () => {
    const d = await api('/api/channels'); setChannels(d.channels);
  }, []);
  const loadChannel = useCallback(async (id) => {
    const d = await api(`/api/channels/${id}`);
    setSelected(d);
    setEditForm({ name: d.channel.name, description: d.channel.description || '' });
  }, []);

  useEffect(() => {
    if (!user) return;
    loadChannels().catch((e) => setError(e.message));
    const join = params.get('join');
    if (join) setJoinCode(join);
  }, [user, loadChannels, params]);

  useEffect(() => {
    if (!selected?.channel?.id) return;
    const socket = getSocket();
    socket.emit('channel:join', selected.channel.id);
    const reload = () => { loadChannel(selected.channel.id).catch(() => {}); loadChannels().catch(() => {}); };
    socket.on('channel:updated', reload);
    socket.on('show:updated', reload);
    return () => { socket.off('channel:updated', reload); socket.off('show:updated', reload); };
  }, [selected?.channel?.id, loadChannel, loadChannels]);

  if (!user) {
    return (
      <main className="page narrow center">
        <div className="auth-card">
          <span className="logo-mark big"><Icon d={I.sliders} size={26} /></span>
          <h1>Channel studio</h1>
          <p className="muted">Login to design your channels and shows.</p>
          <Link className="btn btn-primary btn-lg full" to="/login">Login</Link>
        </div>
      </main>
    );
  }
  const act = (fn) => async (e) => {
    e?.preventDefault(); setError(''); setNotice('');
    try { await fn(); } catch (err) { setError(err.message); }
  };
  const myRole = channels.find((c) => c.id === selected?.channel?.id)?.myRole;
  const canEdit = ['owner', 'editor'].includes(myRole);

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <p className="eyebrow">Studio</p>
          <h1>Design your channels</h1>
        </div>
        <Link className="btn btn-glass" to="/remote"><Icon d={I.remote} size={18} /> Open remote</Link>
      </div>
      {error && <p className="error banner" role="alert">{error}</p>}
      {notice && <p className="notice banner" role="status">{notice}</p>}

      <div className="grid2">
        <section className="panel">
          <h2>My channels</h2>
          {channels.length === 0 && <p className="muted">No channels yet. Create your first one below.</p>}
          <div className="channel-list">
            {channels.map((c, i) => (
              <div key={c.id} className={`channel-row ${selected?.channel?.id === c.id ? 'active' : ''}`}>
                <button className="channel-main" onClick={() => loadChannel(c.id)}>
                  <span className="guide-num">{i + 1}</span>
                  <span className="guide-name">{c.name}<small>{c.description || 'No description'} · {c.myRole}</small></span>
                </button>
                {c.myRole === 'owner' && (
                  <button className="btn btn-danger-ghost btn-sm" onClick={act(async () => {
                    if (!window.confirm(`Delete channel "${c.name}"?`)) return;
                    await api(`/api/channels/${c.id}`, { method: 'DELETE' });
                    setSelected(null); await loadChannels();
                  })}>Delete</button>
                )}
              </div>
            ))}
          </div>

          <form className="form inset" onSubmit={act(async () => {
            const d = await api('/api/channels', { method: 'POST', body: channelForm });
            setChannelForm({ name: '', description: '' }); await loadChannels(); await loadChannel(d.channel.id);
            setNotice(`Channel "${d.channel.name}" created. Add shows on the right.`);
          })}>
            <h3>New channel</h3>
            <label>Channel name<input placeholder="e.g. Morning Shows" required value={channelForm.name} onChange={(e) => setChannelForm({ ...channelForm, name: e.target.value })} /></label>
            <label>Description<input placeholder="Optional" value={channelForm.description} onChange={(e) => setChannelForm({ ...channelForm, description: e.target.value })} /></label>
            <button className="btn btn-primary full">Create channel</button>
          </form>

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
              <p className="muted">Choose a channel on the left to add shows, share it, and manage who can watch or edit.</p>
            </div>
          ) : <>
            <div className="channel-head">
              <span className="channel-avatar">{selected.channel.name.slice(0, 1).toUpperCase()}</span>
              <div>
                <h2>{selected.channel.name}</h2>
                <p className="muted">{selected.channel.description || 'No description'} · your role: {myRole || 'viewer'}</p>
              </div>
            </div>

            <div className="share-box">
              <div>
                <span className="share-label"><Icon d={I.share} size={15} /> Share code</span>
                <strong className="code">{selected.channel.shareCode}</strong>
                <p className="muted">Friends login → Studio → “Join a shared channel” → enter this code. Your edits appear live on their screen.</p>
              </div>
              <div className="share-actions">
                <button className="btn btn-glass btn-sm" onClick={act(async () => {
                  await navigator.clipboard?.writeText(selected.channel.shareCode);
                  setNotice('Share code copied.');
                })}>Copy code</button>
                {canEdit && (
                  <button className="btn btn-ghost btn-sm" onClick={act(async () => {
                    await api(`/api/channels/${selected.channel.id}/share`, { method: 'POST', body: { regenerate: true } });
                    await loadChannel(selected.channel.id); setNotice('New share code generated. The old code no longer works.');
                  })}>New code</button>
                )}
              </div>
            </div>

            {canEdit && (
              <form className="form inset" onSubmit={act(async () => {
                await api(`/api/channels/${selected.channel.id}`, { method: 'PATCH', body: editForm });
                await loadChannels(); await loadChannel(selected.channel.id); setNotice('Channel updated.');
              })}>
                <h3>Edit channel</h3>
                <label>Name<input value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} /></label>
                <label>Description<input value={editForm.description} onChange={(e) => setEditForm({ ...editForm, description: e.target.value })} /></label>
                <button className="btn btn-glass">Save changes</button>
              </form>
            )}

            <h3>Shows <span className="count-pill">{selected.shows.length}</span></h3>
            {selected.shows.length === 0 && <p className="muted">No shows yet — add a video link below and this channel is ready to air.</p>}
            <div className="show-list">
              {selected.shows.map((s, i) => (
                <div key={s.id} className="show-row">
                  <span className="guide-num">{i + 1}</span>
                  <span className="guide-name">{s.title}</span>
                  {canEdit && (
                    <button className="btn btn-danger-ghost btn-sm" onClick={act(async () => {
                      await api(`/api/shows/${s.id}`, { method: 'DELETE' });
                      await loadChannel(selected.channel.id);
                    })}>Delete</button>
                  )}
                </div>
              ))}
            </div>

            {canEdit && <>
              <form className="form inset" onSubmit={act(async () => {
                await api(`/api/channels/${selected.channel.id}/shows`, { method: 'POST', body: showForm });
                setShowForm({ title: '', youtubeUrl: '' }); await loadChannel(selected.channel.id);
                setNotice('Show added to the channel.');
              })}>
                <h3>Add a show</h3>
                <label>Show title<input placeholder="e.g. Evening bhajans" value={showForm.title} onChange={(e) => setShowForm({ ...showForm, title: e.target.value })} /></label>
                <label>Video link<input placeholder="Paste a YouTube URL or video id" required value={showForm.youtubeUrl} onChange={(e) => setShowForm({ ...showForm, youtubeUrl: e.target.value })} /></label>
                <button className="btn btn-primary full">Add show</button>
              </form>

              <form className="row" onSubmit={act(async () => {
                const d = await api(`/api/youtube/search?q=${encodeURIComponent(search)}`);
                setResults(d.results);
              })}>
                <input aria-label="Search videos" placeholder="Search videos (needs YOUTUBE_API_KEY)" value={search} onChange={(e) => setSearch(e.target.value)} />
                <button className="btn btn-glass">Search</button>
              </form>
              <div className="show-list">
                {results.map((r) => (
                  <div key={r.videoId} className="show-row">
                    {r.thumbnail && <img className="show-thumb" src={r.thumbnail} alt="" loading="lazy" />}
                    <span className="guide-name">{r.title}<small>{r.channelTitle}</small></span>
                    <button className="btn btn-primary btn-sm" onClick={act(async () => {
                      await api(`/api/channels/${selected.channel.id}/shows`, { method: 'POST', body: { title: r.title, youtubeUrl: r.youtubeUrl } });
                      await loadChannel(selected.channel.id); setNotice('Show added to the channel.');
                    })}>Add</button>
                  </div>
                ))}
              </div>
            </>}

            <h3>Members <span className="count-pill">{selected.members.length}</span></h3>
            <div className="show-list">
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
        </section>
      </div>
    </main>
  );
}

export default function App() {
  const [user, setUser] = useUser();
  return (
    <>
      <Nav user={user} setUser={setUser} />
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/login" element={<Login setUser={setUser} />} />
        <Route path="/tv" element={<Tv />} />
        <Route path="/remote" element={<Remote user={user} />} />
        <Route path="/admin" element={<Admin user={user} />} />
        <Route path="*" element={<Navigate to="/" />} />
      </Routes>
    </>
  );
}
