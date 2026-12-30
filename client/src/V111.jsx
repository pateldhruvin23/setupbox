import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from './api.js';
import { useGlobalSettings } from './globalConfig.js';
import { loadPrefs, toggleMyList, removeMyList } from './mobilePrefs.js';

/* Telnexa v11.1.0 — surprise advance UX.
   Universal search (Ctrl/Cmd+K), My List, first-visit tour,
   offline/reconnect banner, Jump Back In, install polish.
   All admin-toggleable (settings.v111); defaults on, and an old
   backend without v111 settings still works (undefined = on). */
const on = (settings, key) => settings?.v111?.[key] !== false;
const TOUR_KEY = 'telnexa_tour_v111';
const RECENT_KEY = 'telnexa_palette_recent';
const INSTALL_KEY = 'telnexa_install_dismissed';

const ACTIONS = [
  { id: 'a-guide', label: 'Open TV Guide', hint: 'Live now + catch-up', path: '/guide', icon: '▦' },
  { id: 'a-remote', label: 'Open Phone Remote', hint: 'Control your TV', path: '/remote', icon: '▣' },
  { id: 'a-tv', label: 'Open TV Screen', hint: 'Fullscreen player', path: '/tv', icon: '▶' },
  { id: 'a-watch', label: 'Watch on this phone', hint: 'Mobile TV', path: '/watch', icon: '▷' },
  { id: 'a-store', label: 'Browse Channel Store', hint: 'Add public channels', path: '/store', icon: '✦' },
  { id: 'a-search', label: 'Search shows', hint: 'Smart search', path: '/search', icon: '⌕' },
  { id: 'a-studio', label: 'Open Studio', hint: 'Create channels', path: '/studio', icon: '✎' },
  { id: 'a-profile', label: 'My Profile & Premium', hint: 'Account, plan, settings', path: '/profile', icon: '◉' },
  { id: 'a-tour', label: 'Replay welcome tour', hint: 'Quick Telnexa walkthrough', tour: true, icon: '?' },
];

function watchChannel(navigate, channel) {
  try {
    localStorage.setItem('stb_phone_tv', JSON.stringify({
      channelId: channel.id,
      showId: channel.schedule?.now?.show?.id || channel.shows?.[0]?.id || null,
      mode: 'live', catchUp: false,
    }));
  } catch { /* ignore */ }
  navigate('/watch');
}

export function CommandPalette({ user }) {
  const settings = useGlobalSettings();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(() => new URLSearchParams(window.location.search).has('search'));
  const [q, setQ] = useState('');
  const [channels, setChannels] = useState([]);
  const [active, setActive] = useState(0);
  const [prefs, setPrefs] = useState(loadPrefs);
  const inputRef = useRef(null);
  const enabled = on(settings, 'commandPalette');
  const hidden = ['/tv', '/admin', '/login', '/watch'].includes(pathname);

  useEffect(() => {
    const onKey = (e) => {
      if (!enabled) return;
      const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')
        || document.activeElement?.isContentEditable;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault(); setOpen((v) => !v);
      } else if (e.key === '/' && !typing && !open) {
        e.preventDefault(); setOpen(true);
      }
    };
    const onPrefs = () => setPrefs(loadPrefs());
    window.addEventListener('keydown', onKey);
    window.addEventListener('stb-mobile-prefs', onPrefs);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('stb-mobile-prefs', onPrefs); };
  }, [enabled, open]);

  useEffect(() => {
    if (!open) return;
    setQ(''); setActive(0);
    setTimeout(() => inputRef.current?.focus(), 30);
    let dead = false;
    Promise.allSettled([
      api('/api/store', { token: user ? undefined : '' }),
      user ? api('/api/epg') : Promise.resolve(null),
    ]).then(([store, epg]) => {
      if (dead) return;
      const mine = epg.value?.channels || [];
      const mineIds = new Set(mine.map((c) => c.id));
      const pub = (store.value?.channels || []).filter((c) => !mineIds.has(c.id));
      setChannels([...mine.map((c) => ({ ...c, mine: true })), ...pub]);
    });
    return () => { dead = true; };
  }, [open, user]);

  const items = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const acts = ACTIONS.filter((a) => !needle || `${a.label} ${a.hint}`.toLowerCase().includes(needle))
      .map((a) => ({ ...a, kind: 'action' }));
    const chans = channels
      .filter((c) => !needle || `${c.channelNumber || ''} ${c.name} ${c.category || ''} ${c.description || ''}`.toLowerCase().includes(needle))
      .slice(0, needle ? 12 : 6)
      .map((c) => ({ kind: 'channel', id: `c-${c.id}`, channel: c,
        label: `${c.channelNumber ? `${c.channelNumber} · ` : ''}${c.name}`,
        hint: c.schedule?.now?.show?.title || c.category || (c.mine ? 'In your line-up' : 'From Store') }));
    return needle ? [...chans, ...acts] : [...acts.slice(0, 5), ...chans];
  }, [q, channels]);

  if (!enabled || hidden) return null;
  const choose = (item) => {
    if (!item) return;
    try {
      const recent = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      localStorage.setItem(RECENT_KEY, JSON.stringify([item.label, ...recent.filter((x) => x !== item.label)].slice(0, 5)));
    } catch { /* ignore */ }
    setOpen(false);
    if (item.tour) window.dispatchEvent(new CustomEvent('telnexa-tour'));
    else if (item.kind === 'channel') {
      if (item.channel.mine && user) watchChannel(navigate, item.channel);
      else navigate('/store');
    } else navigate(item.path);
  };
  const onListKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, items.length - 1)); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    if (e.key === 'Enter') { e.preventDefault(); choose(items[active]); }
    if (e.key === 'Escape') setOpen(false);
  };

  return (
    <>
      <button type="button" className="v111-search-pill" onClick={() => setOpen(true)}
        aria-label="Search Telnexa (Control K)">
        <span aria-hidden="true">⌕</span> Search <kbd>Ctrl K</kbd>
      </button>
      {open && (
        <div className="v111-palette-backdrop" role="presentation" onClick={() => setOpen(false)}>
          <div className="v111-palette" role="dialog" aria-modal="true" aria-label="Search Telnexa"
            onClick={(e) => e.stopPropagation()}>
            <div className="v111-palette-head">
              <span aria-hidden="true">⌕</span>
              <input ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }}
                onKeyDown={onListKey} placeholder="Search channels, or jump to Guide, Remote, Store…"
                aria-label="Search channels and actions" />
              <kbd>Esc</kbd>
            </div>
            <div className="v111-palette-list" role="listbox" aria-label="Results">
              {items.length === 0 && <p className="v111-empty">No match — try a channel name or number.</p>}
              {items.map((item, i) => (
                <div key={item.id} role="option" aria-selected={i === active}
                  className={`v111-item ${i === active ? 'active' : ''}`}
                  onMouseEnter={() => setActive(i)} onClick={() => choose(item)}>
                  {item.kind === 'channel' && item.channel.logoUrl
                    ? <img src={item.channel.logoUrl} alt="" loading="lazy" />
                    : <span className="v111-item-icon" aria-hidden="true">{item.icon || '▶'}</span>}
                  <span className="v111-item-text"><strong>{item.label}</strong><small>{item.hint}</small></span>
                  {item.kind === 'channel' && on(settings, 'myList') && (
                    <button type="button" className={`v111-list-btn ${prefs.myList?.some((x) => x.id === item.channel.id) ? 'on' : ''}`}
                      aria-label={`${prefs.myList?.some((x) => x.id === item.channel.id) ? 'Remove' : 'Add'} ${item.channel.name} ${prefs.myList?.some((x) => x.id === item.channel.id) ? 'from' : 'to'} My List`}
                      onClick={(e) => { e.stopPropagation(); setPrefs(toggleMyList(item.channel)); }}>
                      {prefs.myList?.some((x) => x.id === item.channel.id) ? '✓ My List' : '+ My List'}
                    </button>
                  )}
                </div>
              ))}
            </div>
            <p className="v111-palette-foot">↑↓ move · Enter open · + My List saves for later</p>
          </div>
        </div>
      )}
    </>
  );
}

/* v11.4.3 full onboarding: welcome -> channels -> TV/remote -> watch ->
   Premium/ADFREE3 -> notifications. Skippable, progress saved, replayable
   (Ctrl-K "Replay welcome tour", ?tour=1, or telnexa-tour event).
   Admin toggle: settings.v111.onboarding. */
const TOUR = [
  { icon: '📺', title: 'Welcome to Telnexa', body: 'Your TV, your channels. Watch live like real TV, catch up on shows, and control the big screen from your phone.', cta: null },
  { icon: '✦', title: 'Add your channels', body: 'Browse the Channel Store and tap + to add Hindi, Gujarati, English, movies, news, kids and sports channels to your Guide.', cta: { label: 'Open Channel Store', path: '/store' } },
  { icon: '📱', title: 'Phone = remote', body: 'Open the TV screen on your television, pair it once, then change channels, volume and shows from your phone remote.', cta: { label: 'Open Remote', path: '/remote' } },
  { icon: '▶️', title: 'Watch anywhere', body: 'The Guide shows what is live now and next. On your phone, Watch joins live TV at the live point — catch-up stays seekable.', cta: { label: 'Open Guide', path: '/guide' } },
  { icon: '🚫', title: '3 days ad-free — ADFREE3', body: 'Use code ADFREE3 in Profile for 3 days with no ads, free — no Premium needed. Premium adds background play and more.', cta: { label: 'Redeem in Profile', path: '/profile' } },
  { icon: '🔔', title: 'Stay in the loop', body: 'Turn on notifications in Profile for new channels, offers and live-score alerts. You can replay this tour any time with Ctrl K.', cta: { label: 'Notification settings', path: '/profile' } },
];
const TOUR_PROGRESS_KEY = 'telnexa_onboarding_v1143';
export function WelcomeTour() {
  const settings = useGlobalSettings();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [step, setStep] = useState(-1);
  const startedRef = useRef(false);
  useEffect(() => {
    if (startedRef.current) return undefined;
    startedRef.current = true;
    const replay = () => setStep(0);
    window.addEventListener('telnexa-tour', replay);
    if (!on(settings, 'onboarding') || ['/tv', '/admin', '/watch'].includes(pathname)) {
      return () => window.removeEventListener('telnexa-tour', replay);
    }
    let seen = false;
    try { seen = !!localStorage.getItem(TOUR_KEY); } catch { /* ignore */ }
    const forced = new URLSearchParams(window.location.search).has('tour');
    const t = (seen && !forced) ? null : setTimeout(() => setStep(0), 900);
    // Timer intentionally survives config reloads (settings identity changes).
    return () => { window.removeEventListener('telnexa-tour', replay); };
  }, [settings, pathname]);
  if (step < 0 || !on(settings, 'onboarding')) return null;
  const save = (done) => {
    try {
      localStorage.setItem(TOUR_KEY, '1');
      localStorage.setItem(TOUR_PROGRESS_KEY, JSON.stringify({ done, step, at: new Date().toISOString() }));
    } catch { /* ignore */ }
  };
  const close = () => { save(step >= TOUR.length - 1); setStep(-1); };
  const go = (path) => { save(false); setStep(-1); navigate(path); };
  const s = TOUR[step];
  return (
    <div className="v111-tour-backdrop" role="presentation">
      <section className="v111-tour onboarding" role="dialog" aria-modal="true" aria-label={s.title}>
        <p className="v111-tour-eyebrow">Welcome to Telnexa · {step + 1} of {TOUR.length}</p>
        <div className="onboarding-icon" aria-hidden="true">{s.icon}</div>
        <h2>{s.title}</h2><p>{s.body}</p>
        <div className="onboarding-progress" aria-hidden="true"><i style={{ width: `${((step + 1) / TOUR.length) * 100}%` }} /></div>
        <div className="v111-tour-dots" aria-hidden="true">
          {TOUR.map((_, i) => <span key={i} className={i === step ? 'on' : ''} />)}
        </div>
        <div className="v111-tour-actions">
          <button type="button" className="v111-ghost" onClick={close}>Skip</button>
          {step > 0 && <button type="button" className="v111-ghost" onClick={() => setStep(step - 1)}>Back</button>}
          {s.cta && <button type="button" className="v111-ghost onboarding-cta" onClick={() => go(s.cta.path)}>{s.cta.label} →</button>}
          {step < TOUR.length - 1
            ? <button type="button" className="v111-primary" onClick={() => setStep(step + 1)}>Next</button>
            : <button type="button" className="v111-primary" onClick={close}>Start watching</button>}
        </div>
      </section>
    </div>
  );
}

export function OfflineBanner() {
  const settings = useGlobalSettings();
  const [state, setState] = useState(() => (navigator.onLine ? 'online' : 'offline'));
  useEffect(() => {
    let wasOffline = !navigator.onLine;
    const off = () => { wasOffline = true; setState('offline'); };
    const onl = () => { if (!wasOffline) return; wasOffline = false; setState('back'); setTimeout(() => setState('online'), 3500); };
    window.addEventListener('offline', off);
    window.addEventListener('online', onl);
    window.addEventListener('stb-socket-reconnected', onl);
    return () => {
      window.removeEventListener('offline', off);
      window.removeEventListener('online', onl);
      window.removeEventListener('stb-socket-reconnected', onl);
    };
  }, []);
  if (!on(settings, 'offlineBanner') || state === 'online') return null;
  return (
    <div className={`v111-net ${state}`} role="status" aria-live="polite">
      {state === 'offline'
        ? 'You are offline — Telnexa will reconnect automatically. Saved channels stay here.'
        : 'Back online — everything is in sync again.'}
    </div>
  );
}

export function JumpBackIn({ user }) {
  const settings = useGlobalSettings();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [prefs, setPrefs] = useState(loadPrefs);
  useEffect(() => {
    const fn = () => setPrefs(loadPrefs());
    window.addEventListener('stb-mobile-prefs', fn);
    return () => window.removeEventListener('stb-mobile-prefs', fn);
  }, []);
  if (pathname !== '/' || !on(settings, 'jumpBackIn')) return null;
  const list = on(settings, 'myList') ? (prefs.myList || []) : [];
  const watching = prefs.continueWatching || [];
  if (!list.length && !watching.length) return null;
  return (
    <section className="v111-jump" aria-label="Jump back in and My List">
      <div className="v111-jump-head">
        <div><p>Picked up where you left off</p><h2>Jump back in</h2></div>
        <button type="button" className="v111-ghost" onClick={() => navigate('/guide')}>Open Guide</button>
      </div>
      <div className="v111-jump-row">
        {watching.slice(0, 6).map((w) => (
          <button key={w.showId} type="button" className="v111-jump-card"
            onClick={() => {
              try { localStorage.setItem('stb_phone_tv', JSON.stringify({ channelId: w.channelId, showId: w.showId, mode: 'catchup', catchUp: true })); } catch { /* ignore */ }
              navigate(user ? '/watch' : '/login?next=/watch');
            }}>
            {w.poster ? <img src={w.poster} alt="" loading="lazy" /> : <span className="v111-jump-ph">▶</span>}
            <strong>{w.title}</strong><small>{w.channelName || 'Continue watching'}</small>
            {w.dur > 0 && <span className="v111-progress"><i style={{ width: `${Math.min(100, (w.pos / w.dur) * 100)}%` }} /></span>}
          </button>
        ))}
        {list.slice(0, 8).map((c) => (
          <div key={c.id} className="v111-jump-card-wrap">
            <button type="button" className="v111-jump-card"
              onClick={() => navigate(user ? '/guide' : '/store')}>
              {c.logoUrl ? <img src={c.logoUrl} alt="" loading="lazy" /> : <span className="v111-jump-ph">✦</span>}
              <strong>{c.channelNumber ? `${c.channelNumber} · ` : ''}{c.name}</strong>
              <small>My List{c.category ? ` · ${c.category}` : ''}</small>
            </button>
            <button type="button" className="v111-jump-remove" aria-label={`Remove ${c.name} from My List`}
              onClick={() => setPrefs(removeMyList(c.id))}>×</button>
          </div>
        ))}
      </div>
    </section>
  );
}

export function InstallPolish() {
  const settings = useGlobalSettings();
  const { pathname } = useLocation();
  const [prompt, setPrompt] = useState(null);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!on(settings, 'installPrompt')) return undefined;
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone;
    let dismissed = 0;
    try { dismissed = Number(localStorage.getItem(INSTALL_KEY) || 0); } catch { /* ignore */ }
    if (standalone || Date.now() - dismissed < 7 * 864e5) return undefined;
    const onPrompt = (e) => { e.preventDefault(); setPrompt(e); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    const t = setTimeout(() => setShow(true), 25000);
    return () => { window.removeEventListener('beforeinstallprompt', onPrompt); clearTimeout(t); };
  }, [settings]);
  if (!show || !prompt || ['/tv', '/admin', '/watch'].includes(pathname)) return null;
  const dismiss = () => { try { localStorage.setItem(INSTALL_KEY, String(Date.now())); } catch { /* ignore */ } setShow(false); };
  return (
    <aside className="v111-install" aria-label="Install Telnexa">
      <img src="/telnexa-icon.png" alt="" />
      <div><strong>Install Telnexa</strong><small>Full-screen TV + remote, one tap from your home screen.</small></div>
      <button type="button" className="v111-primary" onClick={async () => {
        prompt.prompt(); await prompt.userChoice.catch(() => {}); dismiss();
      }}>Install</button>
      <button type="button" className="v111-ghost" onClick={dismiss} aria-label="Dismiss install prompt">×</button>
    </aside>
  );
}

export default function V111({ user }) {
  return (<>
    <OfflineBanner />
    {/* v11.3: Jump back in removed from home at owner's request */}
    <CommandPalette user={user} />
    <WelcomeTour />
    <InstallPolish />
  </>);
}
