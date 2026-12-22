import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { api, getGuestToken, getSocket, getToken, resetSocket, setGuestToken, setToken } from './api.js';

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
  mic: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z|M5 11a7 7 0 0 0 14 0|M12 18v3|M9 21h6',
  bell: 'M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8|M10 21a2 2 0 0 0 4 0',
  lock: 'M6 11h12v10H6z|M9 11V7a3 3 0 0 1 6 0v4',
  unlock: 'M6 11h12v10H6z|M9 11V7a3 3 0 0 1 5.9-.7',
  store: 'M3 9l1.5-5h15L21 9|M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0|M5 12.5V20h14v-7.5|M9.5 20v-5h5v5',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z|M12 2v2|M12 20v2|M4.9 4.9l1.4 1.4|M17.7 17.7l1.4 1.4|M2 12h2|M20 12h2|M4.9 19.1l1.4-1.4|M17.7 6.3l1.4-1.4',
  moon: 'M20 13A8 8 0 1 1 11 4a6.5 6.5 0 0 0 9 9z',
  qr: 'M4 4h6v6H4z|M14 4h6v6h-6z|M4 14h6v6H4z|M14 14h3v3h-3z|M20 14h.01|M14 20h.01|M20 20h.01',
  download: 'M12 3v12|M7 10l5 5 5-5|M4 21h16',
  calendar: 'M4 6h16v14H4z|M4 10h16|M8 3v4|M16 3v4',
  search: 'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12z|M20 20l-3.8-3.8',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z|M12 7v5l3 2',
  x: 'M6 6l12 12|M18 6L6 18',
  expand: 'M8 3H3v5|M16 3h5v5|M8 21H3v-5|M16 21h5v-5',
  shrink: 'M8 3v5H3|M16 3v5h5|M8 21v-5H3|M16 21v-5h5',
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
const useUser = () => {
  const [user, setUser] = useState(null);
  useEffect(() => {
    if (getToken()) api('/api/auth/me').then((d) => setUser(d.user)).catch(() => setToken(''));
  }, []);
  return [user, setUser];
};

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
  useEffect(() => setBroken(false), [channel?.logoUrl]);
  if (channel?.logoUrl && !broken) {
    return <img className={`chan-logo ${className}`} style={{ width: size, height: size }}
      src={channel.logoUrl} alt="" onError={() => setBroken(true)} />;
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
function useWeather() {
  const [weather, setWeather] = useState(() => {
    try {
      const c = JSON.parse(localStorage.getItem('stb_weather') || 'null');
      return c && Date.now() - c.at < 30 * 60 * 1000 ? c : null;
    } catch { return null; }
  });
  useEffect(() => {
    if (weather) return;
    let cancelled = false;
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
          localStorage.setItem('stb_weather', JSON.stringify(w));
          setWeather(w);
        })
        .catch(() => {});
    };
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (p) => fetchFor(p.coords.latitude.toFixed(4), p.coords.longitude.toFixed(4)),
        () => fetchFor(51.5074, -0.1278), // London fallback
        { timeout: 4000 },
      );
    } else fetchFor(51.5074, -0.1278);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return weather;
}

/* ------------------------------------------------------------------ */
/* Nav: links, theme control, reminders bell, install prompt           */
/* ------------------------------------------------------------------ */
function Nav({ user, setUser, theme, onTheme, installPrompt, onInstall }) {
  const { pathname } = useLocation();
  const [bellOpen, setBellOpen] = useState(false);
  const [reminders, setReminders] = useState([]);
  const [toast, setToast] = useState('');
  const toastTimer = useRef(null);

  const loadReminders = useCallback(() => {
    if (!user) return;
    api('/api/reminders').then((d) => setReminders(d.reminders || [])).catch(() => {});
  }, [user]);
  useEffect(loadReminders, [loadReminders]);

  useEffect(() => {
    if (!user) return;
    const socket = getSocket();
    const onReminder = (n) => {
      const msg = n.message || `${n.title || 'Reminder'} starts at ${fmtTime(n.startsAt)}`;
      setToast(msg);
      clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setToast(''), 8000);
      if ('Notification' in window && Notification.permission === 'granted') {
        try { new Notification(n.title || 'SetupBox reminder', { body: msg, icon: '/icon-192.png' }); } catch { /* ignore */ }
      }
      loadReminders();
    };
    socket.on('notification:reminder', onReminder);
    return () => socket.off('notification:reminder', onReminder);
  }, [user, loadReminders]);

  if (pathname === '/tv') return null; // TV screen is pure player, no website chrome
  const link = (to, label) => <Link to={to} className={pathname === to ? 'active' : ''}>{label}</Link>;
  return (
    <>
      <header className="nav">
        <Link to="/" className="logo"><span className="logo-mark"><Icon d={I.tv} size={18} /></span>SetupBox</Link>
        <nav>
          {link('/tv', 'TV')}
          {link('/remote', 'Remote')}
          {link('/guide', 'Guide')}
          {link('/store', 'Store')}
          {link('/admin', 'Studio')}
          {installPrompt && (
            <button className="btn btn-glass btn-sm nav-install" onClick={onInstall}>
              <Icon d={I.download} size={15} /> Install app
            </button>
          )}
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
          {user && (
            <span className="bell-wrap">
              <button className="icon-btn" aria-label="Reminders" aria-expanded={bellOpen}
                onClick={() => { setBellOpen(!bellOpen); loadReminders(); }}>
                <Icon d={I.bell} size={18} />
                {reminders.length > 0 && <span className="bell-count">{reminders.length}</span>}
              </button>
              {bellOpen && (
                <div className="bell-panel" role="dialog" aria-label="Your reminders">
                  <h3>Reminders</h3>
                  {reminders.length === 0 && <p className="muted small">No reminders yet. Tap the bell next to an upcoming show in the Guide.</p>}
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
                  <p className="muted small">Reminders pop up while the app or browser tab is open.</p>
                </div>
              )}
            </span>
          )}
          {user ? (
            <>
              <span className="nav-user">{user.email}</span>
              <button className="btn btn-ghost btn-sm" onClick={() => { setToken(''); setUser(null); resetSocket(); }}>Log out</button>
            </>
          ) : <Link to="/login" className="btn btn-primary btn-sm">Login</Link>}
        </nav>
      </header>
      {toast && <div className="app-toast" role="status"><Icon d={I.bell} size={17} /> {toast}</div>}
    </>
  );
}

function Home({ installPrompt, onInstall }) {
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone;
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
      <section className="hero hero--cinema" onMouseMove={onHeroMove}
        onMouseLeave={() => { if (heroPostersRef.current) heroPostersRef.current.style.transform = ''; }}>
        <PosterCollage posters={posters} className="poster-collage--hero" />
        <div className="hero-glow" aria-hidden="true" />
        <div className="hero-copy">
        <p className="eyebrow"><Icon d={I.spark} size={14} /> Your own TV network</p>
        <h1>Your TV. Your channels.<br /><span className="grad">Your phone is the remote.</span></h1>
        <p className="hero-sub">
          Design channels and shows, open the player on any TV, and control it from your
          phone — like a real set-top box. Share a channel and it appears on their screen, live.
        </p>
        <div className="hero-cta">
          <Link className="btn btn-primary btn-lg" to="/tv"><Icon d={I.tv} /> Open on TV</Link>
          <Link className="btn btn-glass btn-lg" to="/remote"><Icon d={I.remote} /> Phone remote</Link>
          {installPrompt && (
            <button className="btn btn-glass btn-lg" onClick={onInstall}><Icon d={I.download} /> Install app</button>
          )}
        </div>
        <div className="pill-row" aria-label="Highlights">
          <span className="pill">Live TV guide</span>
          <span className="pill">Voice control</span>
          <span className="pill">Guest remotes</span>
          <span className="pill">QR pairing</span>
        </div>
        {isIos && !standalone && (
          <p className="muted small ios-hint">On iPhone/iPad: tap Share, then “Add to Home Screen” to install SetupBox like an app.</p>
        )}
        </div>
        <div className="hero-posters" ref={heroPostersRef} aria-hidden="true">
          {posters.slice(0, 4).map((poster, i) => (
            <img key={`${poster}-${i}`} className="hero-poster" src={posterSrc(poster)} alt=""
              loading="lazy" style={{ '--i': i }}
              onError={(e) => { e.currentTarget.style.display = 'none'; }} />
          ))}
        </div>
      </section>

      <div className="section-head">
        <p className="eyebrow"><Icon d={I.spark} size={14} /> One box, every screen</p>
        <h2>Everything a set-top box should do</h2>
      </div>
      <div className="cards stagger">
        <Link className="card" to="/tv">
          <span className="card-icon"><Icon d={I.tv} size={24} /></span>
          <h2>TV player</h2>
          <p>A clean, locked full-screen player. On the TV you can only change channel and volume — everything else happens from the phone.</p>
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
          <p>Browse public channels other people have made and add a copy to your own line-up in one tap.</p>
          <span className="card-link">Browse store →</span>
        </Link>
        <Link className="card" to="/admin">
          <span className="card-icon"><Icon d={I.sliders} size={24} /></span>
          <h2>Channel studio</h2>
          <p>Create channels with logos and numbers, schedule shows through the day, import playlists, and share with a code.</p>
          <span className="card-link">Design channels →</span>
        </Link>
      </div>

      <section className="steps">
        <div className="section-head">
          <p className="eyebrow"><Icon d={I.qr} size={14} /> Pair in seconds</p>
          <h2>Up and running in three steps</h2>
        </div>
        <ol className="stagger">
          <li><strong>Open /tv on the television</strong><span>Scan the QR code, or note the pairing code on screen.</span></li>
          <li><strong>Login on your phone → Remote</strong><span>Pair once — the phone remembers your TV.</span></li>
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
      setToken(d.token); setUser(d.user); resetSocket(); navigate('/remote');
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <main className="page narrow page-in">
      <div className="auth-wrap">
        <PosterCollage posters={DEMO_POSTERS} className="poster-collage--auth" />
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
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ */
/* EPG rows — shared by /guide, the remote guide panel and guests      */
/* ------------------------------------------------------------------ */
function EpgRows({ channels, activeChannelId, onSelect, onRemind, minutes }) {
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
              <span className="guide-name">{c.name}<small>{c.description || c.myRole || ''}</small></span>
              {active && <span className="live-pill">ON AIR</span>}
            </div>
            <div className="epg-now">
              {nowE ? <>
                <span className="epg-tag">NOW</span>
                <strong>{entryShow(nowE)?.title || '—'}</strong>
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
/* /guide — full EPG                                                   */
/* ------------------------------------------------------------------ */
function Guide({ user }) {
  const [channels, setChannels] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [minutes, setMinutes] = useState(15);
  const [activeId, setActiveId] = useState('');
  const [loading, setLoading] = useState(true);
  const clock = useClock();
  const tvId = localStorage.getItem('stb_remote_tv') || '';

  const load = useCallback(() => {
    api('/api/epg').then((d) => setChannels(d.channels || []))
      .catch((e) => setError(e.message)).finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    if (!user) return;
    load();
    const t = setInterval(load, 30000);
    let socket;
    let onPlayback;
    if (tvId) {
      socket = getSocket();
      socket.emit('tv:join', tvId);
      onPlayback = (p) => { if (p?.tv?.id === tvId) { setActiveId(p.playback?.channelId || ''); load(); } };
      socket.on('playback:change', onPlayback);
      api(`/api/tvs/${tvId}/playback`).then((p) => setActiveId(p.playback?.channelId || '')).catch(() => {});
    }
    return () => { clearInterval(t); if (socket && onPlayback) socket.off('playback:change', onPlayback); };
  }, [user, load, tvId]);

  if (!user) {
    return (
      <main className="page narrow center page-in">
        <div className="auth-wrap">
        <PosterCollage posters={DEMO_POSTERS} className="poster-collage--auth" />
        <div className="auth-card">
          <span className="logo-mark big"><Icon d={I.guide} size={26} /></span>
          <h1>TV guide</h1>
          <p className="muted">Login to see what is on across your channels. Guests can open the guide from their guest remote.</p>
          <Link className="btn btn-primary btn-lg full" to="/login">Login</Link>
        </div>
        </div>
      </main>
    );
  }
  const select = (c) => {
    setError(''); setNotice('');
    if (!tvId) { setError('Pair a TV first — open the Remote and enter the code shown on the TV, then tap a channel here to switch it.'); return; }
    getSocket().emit('remote:command', { tvId, command: { type: 'selectChannel', channelId: c.id } }, (ack) => {
      if (ack && !ack.ok) setError(ack.error);
      else setNotice(`Switched TV to ${chanLabel(c)}.`);
    });
  };
  return (
    <main className="page page-in">
      <div className="page-head section-head">
        <div>
          <p className="eyebrow"><Icon d={I.guide} size={14} /> TV guide</p>
          <h1>What’s on</h1>
        </div>
        <div className="guide-head-tools">
          <span className="live-clock"><Icon d={I.clock} size={17} /> {fmtClock(clock)}<small>{fmtDate(clock)}</small></span>
          <ReminderMinutes minutes={minutes} setMinutes={setMinutes} />
        </div>
      </div>
      {!tvId && <p className="notice banner">No TV paired on this device yet — <Link className="inline-link" to="/remote">pair one on the Remote page</Link>, then tapping a row switches the TV.</p>}
      {error && <p className="error banner" role="alert">{error}</p>}
      {notice && <p className="notice banner" role="status">{notice}</p>}
      {loading && channels.length === 0
        ? <SkeletonRows count={5} />
        : <EpgRows channels={channels} activeChannelId={activeId} onSelect={select} minutes={minutes}
            onRemind={(s, c) => createReminder(s, c, minutes, setNotice, setError)} />}
    </main>
  );
}

/* ------------------------------------------------------------------ */
/* /store — public channels                                            */
/* ------------------------------------------------------------------ */
function Store({ user }) {
  const [q, setQ] = useState('');
  const [channels, setChannels] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback((query) => {
    api(`/api/store${query ? `?q=${encodeURIComponent(query)}` : ''}`)
      .then((d) => setChannels(d.channels || []))
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(''); }, [load]);
  useEffect(() => {
    const t = setTimeout(() => load(q.trim()), 350);
    return () => clearTimeout(t);
  }, [q, load]);

  const add = async (c) => {
    setBusyId(c.id); setError(''); setNotice('');
    try {
      const d = await api(`/api/store/${c.id}/add`, { method: 'POST', body: {} });
      setNotice(`Added “${d.channel?.name || c.name}” with ${d.copiedShows ?? ''} shows to your line-up. Find it in Studio and on your remote.`);
    } catch (err) { setError(err.message); } finally { setBusyId(''); }
  };
  return (
    <main className="page page-in">
      <div className="page-head section-head">
        <div>
          <p className="eyebrow"><Icon d={I.store} size={14} /> Channel store</p>
          <h1>Public channels</h1>
          <p className="muted">Channels other people have made public. Adding one copies it into your own line-up — your copy is yours to edit.</p>
        </div>
        <Link className="btn btn-glass" to="/admin">Open Studio</Link>
      </div>
      <div className="row store-search">
        <input aria-label="Search public channels" placeholder="Search public channels…" value={q}
          onChange={(e) => setQ(e.target.value)} />
        <button className="btn btn-glass" onClick={() => load(q.trim())}><Icon d={I.search} size={17} /> Search</button>
      </div>
      {error && <p className="error banner" role="alert">{error}</p>}
      {notice && <p className="notice banner" role="status">{notice} <Link className="inline-link" to="/admin">Open Studio</Link></p>}
      {loading && channels.length === 0 && <SkeletonRows count={3} className="skeleton-grid" />}
      {!loading && channels.length === 0 && <p className="muted">No public channels found{q ? ` for “${q}”` : ' yet'}. Make one of yours public in Studio to share it here.</p>}
      <div className="store-grid stagger">
        {channels.map((c) => (
          <article key={c.id} className="store-card">
            <div className="store-card-head">
              <Logo channel={c} size={54} />
              <div>
                <h2>{c.channelNumber != null && <span className="epg-num">{c.channelNumber}</span>} {c.name}</h2>
                <p className="muted small">by {c.ownerName || 'a SetupBox user'} · {c.showCount ?? 0} shows</p>
              </div>
            </div>
            <p className="muted">{c.description || 'No description.'}</p>
            {c.isMine ? (
              <button className="btn btn-ghost full" disabled>Your channel</button>
            ) : user ? (
              <button className="btn btn-primary full" disabled={busyId === c.id} onClick={() => add(c)}>
                {busyId === c.id ? 'Adding…' : 'Add to my channels'}
              </button>
            ) : (
              <Link className="btn btn-primary full" to="/login">Login to add</Link>
            )}
          </article>
        ))}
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
const QUALITY_MAP = { auto: 'default', 360: 'medium', 480: 'large', 720: 'hd720', 1080: 'hd1080' };

function ScreensaverExtras({ weather, clock, pairingCode, saverMin, setSaverMin, showSelect }) {
  return (
    <>
      <div className="saver-clock">{fmtClock(clock)}</div>
      <p className="saver-date">{fmtDate(clock)}{weather ? ` · ${weather.temp}°C · ${weather.label}` : ''}</p>
      {pairingCode && <p className="saver-pair">Pairing code <strong>{pairingCode}</strong></p>}
      {showSelect && (
        <label className="saver-select">Screensaver when paused
          <select aria-label="Screensaver delay" value={saverMin}
            onChange={(e) => setSaverMin(e.target.value)}>
            <option value="1">after 1 minute</option>
            <option value="5">after 5 minutes</option>
            <option value="10">after 10 minutes</option>
            <option value="never">never</option>
          </select>
        </label>
      )}
    </>
  );
}

function Tv() {
  const [state, setState] = useState(null); // nowPlaying payload
  const [controlsOn, setControlsOn] = useState(true);
  const [osdOn, setOsdOn] = useState(false);
  const [soundOn, setSoundOn] = useState(false); // browsers require a tap before sound
  const [toast, setToast] = useState('');
  const [qrUrl, setQrUrl] = useState('');
  const [saverOn, setSaverOn] = useState(false);
  const [saverMin, setSaverMinState] = useState(() => localStorage.getItem('stb_saver_min') || '5');
  const [saverSeed, setSaverSeed] = useState(1);
  const [saverImgOk, setSaverImgOk] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fsDismissed, setFsDismissed] = useState(false);
  const [cursorHidden, setCursorHidden] = useState(false);
  const clock = useClock();
  const weather = useWeather();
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
  const pausedSinceRef = useRef(null);
  const lastActorRef = useRef(null);
  const rootRef = useRef(null);
  const cursorTimer = useRef(null);
  const wakeLockRef = useRef(null);
  const fsTriedRef = useRef(false); // auto-fullscreen is attempted once, on first interaction
  const fsPendingRef = useRef(false);
  stateRef.current = state;
  soundRef.current = soundOn;

  const playback = state?.playback;
  const show = state?.shows?.find((s) => s.id === playback?.showId)
    || entryShow(state?.schedule?.now) || state?.shows?.[0];
  const setSaverMin = (v) => { setSaverMinState(v); localStorage.setItem('stb_saver_min', v); };

  const showToast = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 4000);
  }, []);

  const wake = useCallback(() => {
    setSaverOn(false);
    pausedSinceRef.current = Date.now(); // restart the idle countdown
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
    wake();
    return () => cleanup();
  }, [wake]);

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

  /* Screensaver when paused too long; wake on any playback change
     (e.g. a command from the phone) and restart the idle countdown */
  const prevUpdatedRef = useRef(undefined);
  useEffect(() => {
    const changed = prevUpdatedRef.current !== undefined
      && prevUpdatedRef.current !== playback?.updatedAt;
    prevUpdatedRef.current = playback?.updatedAt;
    if (playback?.playing) { setSaverOn(false); pausedSinceRef.current = null; }
    else if (show && (pausedSinceRef.current === null || changed)) {
      if (changed) setSaverOn(false);
      pausedSinceRef.current = Date.now();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playback?.playing, playback?.updatedAt, !!show]);
  useEffect(() => {
    const t = setInterval(() => {
      if (saverMin === 'never' || playback?.playing || !show || !pausedSinceRef.current) return;
      if (Date.now() - pausedSinceRef.current >= Number(saverMin) * 60000) setSaverOn(true);
    }, 1000);
    return () => clearInterval(t);
  }, [saverMin, playback?.playing, show]);
  useEffect(() => {
    if (!saverOn) return;
    setSaverImgOk(true);
    const t = setInterval(() => { setSaverSeed((s) => s + 1); setSaverImgOk(true); }, 30000);
    return () => clearInterval(t);
  }, [saverOn]);

  /* Apply playback state to the embedded player (programmatically only) */
  const applyToPlayer = useCallback(() => {
    const player = playerRef.current;
    const st = stateRef.current;
    if (!player || !playerReadyRef.current || !st) return;
    const pb = st.playback;
    const cur = st.shows?.find((s) => s.id === pb?.showId) || entryShow(st.schedule?.now) || st.shows?.[0];
    if (!cur) return;
    const quality = QUALITY_MAP[pb?.quality] || 'default';
    try {
      if (currentVideoRef.current !== cur.youtubeVideoId) {
        currentVideoRef.current = cur.youtubeVideoId;
        const schedNow = st.schedule?.now;
        const offset = entryShow(schedNow)?.id === cur.id && schedNow?.offsetSec > 5 ? schedNow.offsetSec : 0;
        const arg = { videoId: cur.youtubeVideoId, startSeconds: offset, suggestedQuality: quality };
        if (pb?.playing) player.loadVideoById(arg);
        else player.cueVideoById(arg);
      } else if (pb?.playing) player.playVideo();
      else player.pauseVideo();
      player.setPlaybackQuality?.(quality); // best-effort: player may adapt anyway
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
            // Auto-next: ask the server for the next show; if that fails,
            // loop the current one like a broadcast channel.
            if (e.data === window.YT.PlayerState.ENDED && stateRef.current?.playback?.playing) {
              getSocket().emit('remote:command',
                { tvId: tvIdRef.current, command: { type: 'nextShow' } },
                (ack) => {
                  if (ack && !ack.ok) {
                    try { playerRef.current.seekTo(0); playerRef.current.playVideo(); } catch { /* ignore */ }
                  }
                });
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
      const map = {
        ArrowUp: { type: 'channelUp' }, ArrowDown: { type: 'channelDown' },
        ArrowRight: { type: 'volumeUp' }, ArrowLeft: { type: 'volumeDown' },
        Backspace: { type: 'previousChannel' }, Escape: { type: 'previousChannel' },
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
  const accent = ACCENTS.includes(state?.ownerTheme?.accent) ? state.ownerTheme.accent : undefined;

  return (
    <main ref={rootRef} data-accent={accent}
      className={`tv ${cursorHidden ? 'cursor-hidden' : ''} ${isFullscreen ? 'is-fullscreen' : ''}`}
      onMouseMove={wake} onTouchStart={wake} onPointerDownCapture={firstInteraction}>
      {show?.youtubeVideoId && playback?.playing && (
        <div className="tv-ambient" aria-hidden="true">
          <img src={`https://i.ytimg.com/vi/${show.youtubeVideoId}/hqdefault.jpg`} alt=""
            onError={(e) => { e.currentTarget.style.display = 'none'; }} />
        </div>
      )}
      <div className="tv-player"><div ref={mountRef} /></div>

      {/* Click shield: taps can never pause/seek/open the video site.
          A tap only unlocks sound and wakes our controls/screensaver. */}
      <button
        className="tv-shield" aria-label="Wake TV controls"
        onClick={() => { setSoundOn(true); wake(); }}
      />

      {!show && (
        <div className="tv-idle">
          <div className="tv-idle-glow" aria-hidden="true" />
          <span className="logo-mark big"><Icon d={I.tv} size={30} /></span>
          <h1>SetupBox</h1>
          <ScreensaverExtras weather={weather} clock={clock} saverMin={saverMin} setSaverMin={setSaverMin} showSelect />
          <p>Pair this TV from your phone</p>
          <div className="pairing">{pairingCode || '······'}</div>
          {qrUrl && (
            <div className="tv-qr">
              <img src={qrUrl} alt={`QR code to pair this TV, code ${pairingCode}`} />
              <span><Icon d={I.qr} size={15} /> Scan to open the remote, already paired</span>
            </div>
          )}
          <p className="tv-idle-sub">Or on your phone: login → Remote → enter this code.<br />Then choose a channel and press play.</p>
        </div>
      )}

      {show && playback && !playback.playing && !saverOn && (
        <div className="tv-paused">
          <span className="tv-paused-icon"><Icon d={I.pause} size={44} /></span>
          <h2>{chanLabel(state?.channel)}</h2>
          <p>{show.title}</p>
          <span className="tv-paused-note">Paused from remote — press play on your phone to continue</span>
        </div>
      )}

      {saverOn && (
        <div className="tv-saver" aria-hidden="true">
          {saverImgOk && (
            <img key={saverSeed} className="tv-saver-img" alt=""
              src={`https://picsum.photos/seed/setupbox${saverSeed}/1920/1080`}
              onError={() => setSaverImgOk(false)} />
          )}
          <div className="tv-saver-shade" />
          <div className="tv-saver-content">
            <ScreensaverExtras weather={weather} clock={clock} pairingCode={pairingCode} />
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

      {!isFullscreen && !fsDismissed && (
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
        <p className="tv-fullscreen-hint">Press Esc or F to exit fullscreen</p>
      )}

      {toast && <div className="tv-toast" role="status">{toast}</div>}

      {/* Channel banner */}
      <div className={`tv-osd ${osdOn && state?.channel ? 'on' : ''}`} aria-live="polite">
        <Logo channel={state?.channel} size={54} className="tv-osd-logo" />
        <div className="tv-osd-main">
          <strong>{state?.channel ? chanLabel(state.channel) : 'No channel'}</strong>
          <span>
            {nowE ? `Now: ${entryShow(nowE)?.title} ${fmtRange(nowE)}` : show?.title || 'Waiting for a channel…'}
            {nextE ? ` · Next: ${entryShow(nextE)?.title} ${fmtTime(nextE.startsAt)}` : ''}
          </span>
          <span className="tv-osd-quality">{playback?.quality && playback.quality !== 'auto' ? `${playback.quality}p` : 'Auto quality'}</span>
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
        <i className="tv-controls-sep" />
        <button className="tv-fullscreen-btn" onClick={toggleFullscreen}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          aria-pressed={isFullscreen}>
          <Icon d={isFullscreen ? I.shrink : I.expand} size={18} /> {isFullscreen ? 'Exit' : 'Fullscreen'}
        </button>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ */
/* Phone remote — looks and feels like a real physical remote.         */
/* Also hosts guest mode, QR pairing, voice, owner lock/guest tools.   */
/* ------------------------------------------------------------------ */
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
  const [guestForm, setGuestForm] = useState({ guestCode: '', pin: '', name: '' });
  const [authTab, setAuthTab] = useState('login');
  const [guests, setGuests] = useState([]);
  const [guestCreate, setGuestCreate] = useState({ pin: '', hours: 4, name: '' });
  const [createdGuest, setCreatedGuest] = useState(null);
  const [heard, setHeard] = useState('');
  const [voiceMsg, setVoiceMsg] = useState('');
  const [typed, setTyped] = useState('');
  const [listening, setListening] = useState(false);
  const [numpadOpen, setNumpadOpen] = useState(false); // collapsed: main controls fit one phone screen
  const pairHandled = useRef(false);

  const isGuest = !user && !!guestToken;
  const pb = now?.playback;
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
    const onPlayback = (p) => p?.tv?.id === tvId && setNow(p);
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

  /* Voice + typed commands */
  const runVoiceCommand = useCallback((raw) => {
    const text = raw.trim().toLowerCase().replace(/[.!?]+$/, '');
    setHeard(raw.trim());
    const done = (msg) => setVoiceMsg(msg);
    const numMatch = text.match(/(?:channel|ch)\s*(\d{1,4})/) || text.match(/^(\d{1,4})$/);
    const qualityMatch = text.match(/quality\s*(auto|360|480|720|1080)/) || text.match(/^(360|480|720|1080)p?$/);
    if (/channel up|next channel/.test(text)) { command({ type: 'channelUp' }); return done('Channel up'); }
    if (/channel down|previous channel|last channel/.test(text) && !/back/.test(text)) { command({ type: 'channelDown' }); return done('Channel down'); }
    if (/volume up|louder/.test(text)) { command({ type: 'volumeUp' }); return done('Volume up'); }
    if (/volume down|quieter|softer/.test(text)) { command({ type: 'volumeDown' }); return done('Volume down'); }
    if (/unmute/.test(text)) { if (pb?.muted) command({ type: 'toggleMute' }); return done('Unmuted'); }
    if (/mute/.test(text)) { if (!pb?.muted) command({ type: 'toggleMute' }); return done('Muted'); }
    if (/pause|stop/.test(text)) { if (pb?.playing) command({ type: 'togglePlay' }); return done('Paused'); }
    if (/^(play|resume|start)/.test(text)) { if (!pb?.playing) command({ type: 'togglePlay' }); return done('Playing'); }
    if (/guide/.test(text)) { if (!guideOn) toggleGuide(); return done('Guide open'); }
    if (/next show/.test(text)) { command({ type: 'nextShow' }); return done('Next show'); }
    if (/previous show|last show/.test(text)) { command({ type: 'previousShow' }); return done('Previous show'); }
    if (/^(back|previous|go back)$/.test(text)) { command({ type: 'previousChannel' }); return done('Previous channel'); }
    if (qualityMatch) {
      const q = qualityMatch[1] === 'auto' ? 'auto' : qualityMatch[1];
      command({ type: 'setQuality', quality: q });
      return done(`Quality ${q === 'auto' ? 'Auto' : `${q}p`} (best effort)`);
    }
    if (numMatch) {
      command({ type: 'selectChannelNumber', channelNumber: Number(numMatch[1]) });
      return done(`Channel ${numMatch[1]}`);
    }
    const nameMatch = text.match(/(?:change to|switch to|go to|play|watch|channel)\s+(.+)/);
    const wanted = (nameMatch ? nameMatch[1] : text).trim();
    const found = channels.find((c) => c.name.toLowerCase() === wanted)
      || channels.find((c) => c.name.toLowerCase().includes(wanted))
      || channels.find((c) => wanted.includes(c.name.toLowerCase()));
    if (found) {
      command({ type: 'selectChannel', channelId: found.id });
      return done(`Changed to ${chanLabel(found)}`);
    }
    return done(`Sorry, I didn't understand “${raw.trim()}”. Try “channel up”, “volume down”, “channel 102” or “change to <channel name>”.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channels, command, pb?.muted, pb?.playing, guideOn, tvId]);

  const startListening = () => {
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Rec) {
      setVoiceMsg('Voice input is not supported in this browser (Safari support is limited) — type a command below instead.');
      return;
    }
    const rec = new Rec();
    rec.lang = 'en-GB';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    setListening(true);
    setVoiceMsg('Listening…');
    rec.onresult = (e) => { setListening(false); runVoiceCommand(e.results[0][0].transcript); };
    rec.onerror = (e) => { setListening(false); setVoiceMsg(`Voice error: ${e.error}. You can type a command below.`); };
    rec.onend = () => setListening(false);
    try { rec.start(); } catch { setListening(false); }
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
        <div className="auth-card">
          <span className="logo-mark big"><Icon d={I.remote} size={26} /></span>
          <h1>Your remote is waiting</h1>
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
              <strong>{buffer ? `CH ${buffer}…` : now?.channel ? chanLabel(now.channel) : 'No channel selected'}</strong>
              <span>{buffer ? 'Back deletes a digit' : nowShow?.title || 'Pick a channel from the guide'}</span>
              {lastActor && <span className="remote-last">Last: {lastActor.name} {lastActor.action}</span>}
            </div>
            <div className="remote-display-meta">
              <span>{pb?.playing ? 'Playing' : 'Paused'}</span>
              <span>{pb?.muted ? 'Muted' : `Vol ${pb?.volume ?? 50}`}</span>
              <span>{pb?.quality && pb.quality !== 'auto' ? `${pb.quality}p` : 'Auto'}</span>
            </div>
          </div>
          {buffer && <div className="entry-display" aria-live="polite">{buffer}</div>}
          <div className="remote-row remote-row-top">
            <span className="remote-brand">SETUPBOX</span>
          </div>
        </div>

        <div className="remote-zone remote-zone--channel-volume">
          <span className="remote-zone-label">Channel &amp; volume</span>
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
            <button className="rbtn rbtn-power" onClick={() => command({ type: 'toggleMute' })} aria-label="Mute / unmute">
              <Icon d={pb?.muted ? I.mute : I.power} size={19} /><small>MUTE</small>
            </button>
          </div>
        </div>

        <div className="remote-zone remote-zone--more">
          <span className="remote-zone-label">More</span>
          <div className="remote-row">
            <button className="rbtn" onClick={toggleGuide} aria-expanded={guideOn}><Icon d={I.guide} size={19} /><small>GUIDE</small></button>
            <button className="rbtn" onClick={() => command({ type: 'previousChannel' })}><Icon d={I.back} size={19} /><small>BACK</small></button>
            <button className="rbtn" onClick={() => navigate('/')}><Icon d={I.home} size={19} /><small>HOME</small></button>
            <button className="rbtn" onClick={() => navigate(user ? '/admin' : '/store')} aria-label={user ? 'Channel studio' : 'Channel store'}>
              <Icon d={user ? I.sliders : I.store} size={19} /><small>{user ? 'STUDIO' : 'STORE'}</small>
            </button>
          </div>
          <div className="voice-ctl">
            <button className={`rbtn voice-btn ${listening ? 'listening' : ''}`} onClick={startListening}
              aria-label="Voice command">
              <Icon d={I.mic} size={20} /><small>{listening ? 'LISTENING' : 'VOICE'}</small>
            </button>
            <form className="voice-form" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) { runVoiceCommand(typed); setTyped(''); } }}>
              <input aria-label="Type a command" placeholder='Try "channel 102" or "volume up"'
                value={typed} onChange={(e) => setTyped(e.target.value)} />
              <button className="btn btn-glass btn-sm">Go</button>
            </form>
          </div>
          {(heard || voiceMsg) && (
            <p className="voice-msg" role="status">
              {heard && <span>Heard: “{heard}” — </span>}{voiceMsg}
            </p>
          )}
          <div className="quality-ctl" role="group" aria-label="Video quality">
            {['auto', '360', '480', '720', '1080'].map((q) => (
              <button key={q} className={(pb?.quality || 'auto') === q ? 'on' : ''}
                aria-pressed={(pb?.quality || 'auto') === q}
                title="Quality is best-effort — the player may adapt to your connection"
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
                <button onClick={() => command({ type: 'toggleMute' })} aria-label="Mute"><Icon d={pb?.muted ? I.mute : I.vol} size={18} /></button>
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
            Guest remote{guestName ? ` for ${guestName}` : ''} — access expires at the time the owner set.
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
        <p className="quality-note">Quality is best-effort — the player may adapt to your connection.</p>
      </section>
    </main>
  );
}

/* ------------------------------------------------------------------ */
/* Studio (admin): channels, shows, scheduling, sharing, import        */
/* ------------------------------------------------------------------ */
const emptyChannelForm = () => ({ name: '', description: '', channelNumber: '', logoUrl: '', isPublic: false });
function channelPayload(f) {
  return {
    name: f.name,
    description: f.description,
    channelNumber: f.channelNumber === '' || f.channelNumber == null ? null : Number(f.channelNumber),
    logoUrl: f.logoUrl || null,
    isPublic: !!f.isPublic,
  };
}

/** Logo URL + file upload (data URL, max 200KB) with preview. */
function LogoField({ form, setForm, setError }) {
  const onFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 200 * 1024) {
      setError(`Logo image is ${Math.round(file.size / 1024)}KB — please pick one under 200KB.`);
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setForm({ ...form, logoUrl: String(reader.result) });
    reader.readAsDataURL(file);
  };
  return (
    <>
      <label>Channel logo
        <span className="logo-field">
          <Logo channel={{ name: form.name, logoUrl: form.logoUrl }} size={44} />
          <input placeholder="Logo image URL (optional)" value={form.logoUrl?.startsWith('data:') ? '' : form.logoUrl || ''}
            onChange={(e) => setForm({ ...form, logoUrl: e.target.value })} />
        </span>
      </label>
      <label>…or upload a logo (max 200KB)
        <input type="file" accept="image/*" onChange={onFile} />
      </label>
      {form.logoUrl?.startsWith('data:') && (
        <button type="button" className="link" onClick={() => setForm({ ...form, logoUrl: '' })}>Remove uploaded logo</button>
      )}
    </>
  );
}

function ChannelFields({ form, setForm, setError, idPrefix }) {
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
      <LogoField form={form} setForm={setForm} setError={setError} />
      <label className="toggle-row">
        <input type="checkbox" checked={!!form.isPublic}
          onChange={(e) => setForm({ ...form, isPublic: e.target.checked })} />
        <span>Public channel
          <small>Listed in the Channel Store so anyone can add a copy to their line-up. Private channels are only visible to members and people with the share code.</small>
        </span>
      </label>
    </>
  );
}

function Admin({ user }) {
  const [channels, setChannels] = useState([]);
  const [selected, setSelected] = useState(null);
  const [channelForm, setChannelForm] = useState(emptyChannelForm());
  const [editForm, setEditForm] = useState(emptyChannelForm());
  const [showForm, setShowForm] = useState({ title: '', youtubeUrl: '', scheduleTime: '', durationMin: '' });
  const [editingShow, setEditingShow] = useState(null);
  const [editShowForm, setEditShowForm] = useState({ title: '', scheduleTime: '', durationMin: '' });
  const [joinCode, setJoinCode] = useState('');
  const [search, setSearch] = useState('');
  const [results, setResults] = useState([]);
  const [importForm, setImportForm] = useState({ playlistUrl: '', name: '', target: 'new' });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [params] = useSearchParams();

  const loadChannels = useCallback(async () => {
    const d = await api('/api/channels'); setChannels(d.channels); setLoading(false);
  }, []);
  const loadChannel = useCallback(async (id) => {
    const d = await api(`/api/channels/${id}`);
    setSelected(d);
    setEditForm({
      name: d.channel.name,
      description: d.channel.description || '',
      channelNumber: d.channel.channelNumber ?? '',
      logoUrl: d.channel.logoUrl || '',
      isPublic: !!d.channel.isPublic,
    });
  }, []);

  useEffect(() => {
    if (!user) return;
    loadChannels().catch((e) => { setError(e.message); setLoading(false); });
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
      <main className="page narrow center page-in">
        <div className="auth-wrap">
        <PosterCollage posters={DEMO_POSTERS} className="poster-collage--auth" />
        <div className="auth-card">
          <span className="logo-mark big"><Icon d={I.sliders} size={26} /></span>
          <h1>Channel studio</h1>
          <p className="muted">Login to design your channels and shows.</p>
          <Link className="btn btn-primary btn-lg full" to="/login">Login</Link>
        </div>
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
  const showPayload = (f) => ({
    title: f.title,
    ...(f.youtubeUrl !== undefined ? { youtubeUrl: f.youtubeUrl } : {}),
    scheduleTime: f.scheduleTime || null,
    durationSec: f.durationMin === '' || f.durationMin == null ? null : Math.round(Number(f.durationMin) * 60),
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
      {error && <p className="error banner" role="alert">{error}</p>}
      {notice && <p className="notice banner" role="status">{notice}</p>}

      <div className="grid2">
        <section className="panel">
          <div className="section-head">
            <p className="eyebrow">Line-up</p>
            <h2>My channels</h2>
          </div>
          {loading && channels.length === 0 && <SkeletonRows count={3} />}
          {!loading && channels.length === 0 && <p className="muted">No channels yet. Create your first one below.</p>}
          <div className="channel-list stagger">
            {channels.map((c, i) => (
              <div key={c.id} className={`channel-row ${selected?.channel?.id === c.id ? 'active' : ''}`}>
                <button className="channel-main" onClick={() => loadChannel(c.id)}>
                  <span className="epg-num">{c.channelNumber ?? i + 1}</span>
                  <Logo channel={c} size={38} />
                  <span className="guide-name">{c.name}
                    <small>{c.description || 'No description'} · {c.myRole}{c.isPublic ? ' · public' : ''}</small>
                  </span>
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
            const d = await api('/api/channels', { method: 'POST', body: channelPayload(channelForm) });
            setChannelForm(emptyChannelForm()); await loadChannels(); await loadChannel(d.channel.id);
            setNotice(`Channel "${d.channel.name}" created. Add shows on the right.`);
          })}>
            <h3>New channel</h3>
            <ChannelFields form={channelForm} setForm={setChannelForm} setError={setError} idPrefix="new" />
            <button className="btn btn-primary full">Create channel</button>
          </form>

          <form className="form inset" onSubmit={act(async () => {
            const body = { playlistUrl: importForm.playlistUrl };
            if (importForm.name.trim()) body.name = importForm.name.trim();
            if (importForm.target === 'selected' && selected?.channel?.id) body.channelId = selected.channel.id;
            const d = await api('/api/channels/import-playlist', { method: 'POST', body });
            setImportForm({ playlistUrl: '', name: '', target: 'new' });
            await loadChannels();
            if (d.channel?.id) await loadChannel(d.channel.id);
            setNotice(`Imported ${d.added ?? 0} shows into “${d.channel?.name || 'channel'}”.`);
          })}>
            <h3>Import a YouTube playlist</h3>
            <label>Playlist URL<input required placeholder="https://www.youtube.com/playlist?list=…"
              value={importForm.playlistUrl} onChange={(e) => setImportForm({ ...importForm, playlistUrl: e.target.value })} /></label>
            <label>Channel name (optional)<input placeholder="Defaults to the playlist title"
              value={importForm.name} onChange={(e) => setImportForm({ ...importForm, name: e.target.value })} /></label>
            <label>Add shows to
              <select value={importForm.target} onChange={(e) => setImportForm({ ...importForm, target: e.target.value })}>
                <option value="new">A new channel</option>
                <option value="selected" disabled={!selected}>Selected channel{selected ? ` (${selected.channel.name})` : ' — pick one first'}</option>
              </select>
            </label>
            <button className="btn btn-glass full">Import playlist</button>
            <p className="muted small">Playlist import needs YOUTUBE_API_KEY set on the server — if it is missing you will see a message saying so.</p>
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
              <p className="muted">Choose a channel on the left to add shows, schedule them, share the channel, and manage who can watch or edit.</p>
            </div>
          ) : <>
            <div className="channel-head">
              <Logo channel={selected.channel} size={58} />
              <div>
                <h2>{chanLabel(selected.channel)}</h2>
                <p className="muted">{selected.channel.description || 'No description'} · your role: {myRole || 'viewer'}{selected.channel.isPublic ? ' · public in Store' : ''}</p>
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
                await api(`/api/channels/${selected.channel.id}`, { method: 'PATCH', body: channelPayload(editForm) });
                await loadChannels(); await loadChannel(selected.channel.id); setNotice('Channel updated.');
              })}>
                <h3>Edit channel</h3>
                <ChannelFields form={editForm} setForm={setEditForm} setError={setError} idPrefix="edit" />
                <button className="btn btn-glass">Save changes</button>
              </form>
            )}

            <h3>Shows <span className="count-pill">{selected.shows.length}</span></h3>
            <p className="muted small"><Icon d={I.calendar} size={14} /> Give shows a start time and duration to build a daily repeating schedule — the guide and TV follow it automatically. Shows without a time play in list order.</p>
            {selected.shows.length === 0 && <p className="muted">No shows yet — add a video link below and this channel is ready to air.</p>}
            <div className="show-list stagger">
              {selected.shows.map((s, i) => (
                <div key={s.id} className="show-block">
                  <div className="show-row">
                    <span className="guide-num">{i + 1}</span>
                    <span className="guide-name">{s.title}
                      <small>
                        {s.scheduleTime ? `Daily at ${s.scheduleTime}` : 'No set time'}
                        {s.durationSec ? ` · ${Math.round(s.durationSec / 60)} min` : ''}
                      </small>
                    </span>
                    {canEdit && <>
                      <button className="btn btn-glass btn-sm" onClick={() => {
                        setEditingShow(editingShow === s.id ? null : s.id);
                        setEditShowForm({
                          title: s.title,
                          scheduleTime: s.scheduleTime || '',
                          durationMin: s.durationSec ? Math.round(s.durationSec / 60) : '',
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
                      <button className="btn btn-primary btn-sm">Save show</button>
                    </form>
                  )}
                </div>
              ))}
            </div>

            {canEdit && <>
              <form className="form inset" onSubmit={act(async () => {
                await api(`/api/channels/${selected.channel.id}/shows`, { method: 'POST', body: showPayload(showForm) });
                setShowForm({ title: '', youtubeUrl: '', scheduleTime: '', durationMin: '' });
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
                <button className="btn btn-primary full">Add show</button>
              </form>

              <form className="row" onSubmit={act(async () => {
                const d = await api(`/api/youtube/search?q=${encodeURIComponent(search)}`);
                setResults(d.results);
              })}>
                <input aria-label="Search videos" placeholder="Search videos (needs YOUTUBE_API_KEY)" value={search} onChange={(e) => setSearch(e.target.value)} />
                <button className="btn btn-glass">Search</button>
              </form>
              <div className="show-list stagger">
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
        </section>
      </div>
    </main>
  );
}

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return null;
}

export default function App() {
  const [user, setUser] = useUser();
  const [theme, setTheme] = useState(loadTheme);
  const [installPrompt, setInstallPrompt] = useState(null);

  useEffect(() => { applyTheme(theme); }, []); // eslint-disable-line
  /* Account theme wins on login / session restore */
  useEffect(() => {
    if (user?.theme && ACCENTS.includes(user.theme.accent)) {
      const t = { mode: user.theme.mode === 'light' ? 'light' : 'dark', accent: user.theme.accent };
      setTheme(t); applyTheme(t);
    }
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
      <ScrollToTop />
      <Nav user={user} setUser={setUser} theme={theme} onTheme={onTheme}
        installPrompt={installPrompt} onInstall={onInstall} />
      <Routes>
        <Route path="/" element={<Home installPrompt={installPrompt} onInstall={onInstall} />} />
        <Route path="/login" element={<Login setUser={setUser} />} />
        <Route path="/tv" element={<Tv />} />
        <Route path="/remote" element={<Remote user={user} theme={theme} onTheme={onTheme} />} />
        <Route path="/guide" element={<Guide user={user} />} />
        <Route path="/store" element={<Store user={user} />} />
        <Route path="/admin" element={<Admin user={user} />} />
        <Route path="*" element={<Navigate to="/" />} />
      </Routes>
    </>
  );
}
