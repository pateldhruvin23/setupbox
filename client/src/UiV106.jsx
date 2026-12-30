import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, getToken } from './api.js';
import { haptic, loadPrefs, toggleFavourite } from './mobilePrefs.js';

/* v10.6 UI polish: skeletons, channel cards, home live rows, search,
   studio tabs, accessibility, pull-to-refresh. No auth/feature changes. */

const Icon = ({ d, size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d.split('|').map((p, i) => <path key={i} d={p} />)}
  </svg>
);
const I = {
  play: 'M7 4l13 8-13 8z', heart: 'M12 20s-7-4.3-9.3-8.6C1 8 3 4.5 6.6 4.5c2 0 3.4 1.1 4.4 2.6l1 1.5 1-1.5c1-1.5 2.4-2.6 4.4-2.6C21 4.5 23 8 21.3 11.4 19 15.7 12 20 12 20z',
  search: 'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12z|M20 20l-3.8-3.8',
  mic: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z|M5 11a7 7 0 0 0 14 0|M12 18v3|M9 21h6',
  x: 'M6 6l12 12|M18 6L6 18', tv: 'M3 5h18v12H3z|M9 21h6',
  spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.6L20 8|M20 3v5h-5',
};
const entryShow = (e) => e?.show || e || null;
const posterOf = (sh) => sh?.poster_url || sh?.posterUrl || sh?.thumbnail
  || (sh?.youtubeVideoId ? `https://i.ytimg.com/vi/${sh.youtubeVideoId}/hqdefault.jpg` : '');
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');
function progressOf(entry) {
  if (!entry?.startsAt || !entry?.endsAt) return 0;
  const s = new Date(entry.startsAt).getTime(); const e = new Date(entry.endsAt).getTime();
  return e > s ? Math.min(1, Math.max(0, (Date.now() - s) / (e - s))) : 0;
}
export function useSlow(loading, ms = 3500) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) { setSlow(false); return undefined; }
    const t = setTimeout(() => setSlow(true), ms);
    return () => clearTimeout(t);
  }, [loading, ms]);
  return slow;
}
export function SlowNotice({ show, onRetry }) {
  if (!show) return null;
  return (
    <p className="notice banner slow-notice" role="status">
      Still loading — the server may be waking up. Your saved screen will appear as soon as it answers.
      {onRetry && <button type="button" className="btn btn-glass btn-sm" onClick={onRetry}>Retry</button>}
    </p>
  );
}
const Sk = ({ className = '', style }) => <span className={`skeleton ${className}`} style={style} aria-hidden="true" />;
export function PageSkeleton({ variant = 'home', label = 'Loading Telnexa' }) {
  const slow = useSlow(true, 4500);
  return (
    <main className="page page-in skeleton-page" aria-busy="true" aria-label={label}>
      <span className="sr-only" role="status">{label}…</span>
      {variant === 'login' ? (
        <div className="auth-wrap skeleton-auth">
          <div className="skeleton-poster-grid">{[0,1,2,3,4,5].map((i) => <Sk key={i} className="skeleton-poster" />)}</div>
          <div className="auth-card skeleton-cardbox">
            <Sk className="skeleton-logo" /><Sk className="skeleton-line w55" /><Sk className="skeleton-line w80" />
            <Sk className="skeleton-input" /><Sk className="skeleton-input" /><Sk className="skeleton-button" />
          </div>
        </div>
      ) : (
        <>
          <div className="skeleton-hero">
            <div><Sk className="skeleton-line w35" /><Sk className="skeleton-title" /><Sk className="skeleton-title short" />
              <Sk className="skeleton-line w80" /><div className="skeleton-actions"><Sk className="skeleton-button" /><Sk className="skeleton-button ghost" /></div></div>
            <div className="skeleton-poster-row">{[0,1,2,3].map((i) => <Sk key={i} className="skeleton-poster" />)}</div>
          </div>
          <div className="skeleton-section-head"><Sk className="skeleton-line w35" /></div>
          <div className={`skeleton-cards ${variant === 'guide' || variant === 'studio' || variant === 'admin' ? 'rows' : ''}`}>
            {[0,1,2,3,4,5].map((i) => (
              <div key={i} className="skeleton-channel-card">
                <Sk className="skeleton-card-poster" /><Sk className="skeleton-line w80" /><Sk className="skeleton-line w55" />
              </div>
            ))}
          </div>
        </>
      )}
      <SlowNotice show={slow} onRetry={() => window.location.reload()} />
    </main>
  );
}
export function EmptyState({ title, text, actionTo, actionLabel, onAction }) {
  return (
    <section className="empty-state empty-state-v106">
      <span className="card-icon"><Icon d={I.tv} size={26} /></span>
      <h2>{title}</h2><p className="muted">{text}</p>
      {actionTo && <Link className="btn btn-primary" to={actionTo}>{actionLabel}</Link>}
      {onAction && <button type="button" className="btn btn-primary" onClick={onAction}>{actionLabel}</button>}
    </section>
  );
}
function Logo106({ channel, size = 44 }) {
  const [broken, setBroken] = useState(false);
  const src = channel?.logoUrl || channel?.logo_url || '';
  if (src && !broken) return <img className="chan-logo" style={{ width: size, height: size }} src={src} alt="" onError={() => setBroken(true)} />;
  return <span className="chan-logo chan-logo-fallback" style={{ width: size, height: size }}>{(channel?.name || '?').slice(0, 1).toUpperCase()}</span>;
}
export function ChannelCard106({ channel, favourite, onFavourite, onOpen, badge }) {
  const now = channel.schedule?.now; const next = channel.schedule?.next;
  const show = entryShow(now) || channel.shows?.[0];
  const poster = posterOf(show) || channel.bannerUrl || channel.logoUrl || '';
  return (
    <article className="channel-card-v106">
      <button type="button" className="channel-card-main" onClick={() => onOpen?.(channel)}
        aria-label={`Watch ${channel?.name || 'channel'}${show ? `, now ${show.title}` : ''}`}>
        <span className="channel-card-poster">
          {poster ? <img src={poster} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : <Icon d={I.tv} size={34} />}
          <span className="channel-card-shade" />
          {now && <span className="live-pill channel-card-live"><i />LIVE</span>}
          {badge && <span className="channel-card-badge">{badge}</span>}
          <span className="channel-card-play"><Icon d={I.play} size={18} /></span>
          {now && <span className="channel-card-progress"><i style={{ width: `${Math.round(progressOf(now) * 100)}%` }} /></span>}
        </span>
        <span className="channel-card-body">
          <Logo106 channel={channel} size={42} />
          <span className="channel-card-copy">
            <strong>{channel.channelNumber != null ? `${channel.channelNumber} · ` : ''}{channel.name}</strong>
            <small>{show?.title || channel.description || 'Ready to watch'}</small>
            {next && <small className="channel-card-next">Next {fmtTime(next.startsAt)} · {entryShow(next)?.title}</small>}
          </span>
        </span>
      </button>
      {onFavourite && (
        <button type="button" className={`fav-btn channel-card-fav ${favourite ? 'on' : ''}`}
          aria-label={`${favourite ? 'Remove' : 'Add'} ${channel.name} ${favourite ? 'from' : 'to'} favourites`}
          aria-pressed={!!favourite} onClick={() => onFavourite(channel.id)}>
          <Icon d={I.heart} size={17} />
        </button>
      )}
    </article>
  );
}
function Row106({ title, eyebrow, channels, favourites, onFavourite, onOpen, badgeFor }) {
  if (!channels.length) return null;
  return (
    <section className="home-row-v106" aria-label={title}>
      <div className="section-head row-head-v106"><div><p className="eyebrow">{eyebrow}</p><h2>{title}</h2></div>
        <Link className="btn btn-ghost btn-sm" to="/guide">Guide</Link></div>
      <div className="channel-row-v106">
        {channels.map((c) => <ChannelCard106 key={c.id} channel={c} favourite={favourites.includes(c.id)}
          onFavourite={onFavourite} onOpen={onOpen} badge={badgeFor?.(c)} />)}
      </div>
    </section>
  );
}
export function HomeLiveRows({ user }) {
  const [channels, setChannels] = useState(null);
  const [error, setError] = useState('');
  const [favourites, setFavourites] = useState(() => loadPrefs().favourites);
  const navigate = useNavigate();
  const load = useCallback(() => {
    if (!user) return;
    api('/api/epg', { swr: true, onUpdate: (d) => { setChannels((Array.isArray(d?.channels) ? d.channels : []).filter(Boolean)); setError(''); } })
      .then((d) => { setChannels((Array.isArray(d?.channels) ? d.channels : []).filter(Boolean)); setError(''); })
      .catch((e) => { setChannels((c) => c || []); setError(e.message); });
  }, [user?.id]); // eslint-disable-line
  useEffect(load, [load]);
  useEffect(() => {
    const onPull = () => load();
    window.addEventListener('stb-pull-refresh', onPull);
    return () => window.removeEventListener('stb-pull-refresh', onPull);
  }, [load]);
  const slow = useSlow(user && channels === null);
  if (!user) return null;
  if (channels === null) return (
    <section aria-busy="true" aria-label="Loading live channels">
      <div className="skeleton-cards">{[0,1,2,3].map((i) => <div key={i} className="skeleton-channel-card"><Sk className="skeleton-card-poster" /><Sk className="skeleton-line w80" /><Sk className="skeleton-line w55" /></div>)}</div>
      <SlowNotice show={slow} onRetry={load} />
    </section>
  );
  const open = (c) => {
    haptic(14);
    try { localStorage.setItem('stb_phone_tv', JSON.stringify({ channelId: c.id, showId: entryShow(c.schedule?.now)?.id || c.shows?.[0]?.id, mode: 'live' })); } catch {}
    navigate('/watch');
  };
  const onFavourite = (id) => setFavourites(toggleFavourite(id).favourites);
  const live = channels.filter((c) => c.schedule?.now);
  const premium = channels.filter((c) => c.premiumOnly || c.isPremium || c.premium);
  const forYou = [...channels].sort((a, b) =>
    (favourites.includes(b.id) - favourites.includes(a.id)) || ((b.featured ? 1 : 0) - (a.featured ? 1 : 0))).slice(0, 10);
  return (
    <>
      {error && <p className="error banner" role="alert">{error} <button className="btn btn-glass btn-sm" onClick={load}>Retry</button></p>}
      {!channels.length && !error && <EmptyState title="No channels yet" text="Add a public channel from the Store, or create your own in Studio."
        actionTo="/store" actionLabel="Browse channels" />}
      <Row106 title="Live now" eyebrow="On air" channels={live.slice(0, 12)} favourites={favourites} onFavourite={onFavourite} onOpen={open} />
      <Row106 title="For you" eyebrow="Picked from your line-up" channels={forYou} favourites={favourites} onFavourite={onFavourite} onOpen={open}
        badgeFor={(c) => (c.featured ? 'Featured' : '')} />
      <Row106 title="Premium" eyebrow="Premium channels" channels={premium.slice(0, 12)} favourites={favourites} onFavourite={onFavourite} onOpen={open} badgeFor={() => 'Premium'} />
    </>
  );
}
export function SearchPage({ user }) {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') || '');
  const [channels, setChannels] = useState(null);
  const [category, setCategory] = useState('All');
  const [recent, setRecent] = useState(() => { try { return JSON.parse(localStorage.getItem('stb_recent_searches') || '[]'); } catch { return []; } });
  const [favourites, setFavourites] = useState(() => loadPrefs().favourites);
  const [listening, setListening] = useState(false);
  const navigate = useNavigate();
  const load = useCallback(() => {
    if (!user) return;
    Promise.allSettled([api('/api/epg'), api('/api/store')]).then(([epg, store]) => {
      const map = new Map();
      for (const c of [...(epg.value?.channels || []), ...(store.value?.channels || [])]) if (!map.has(c.id)) map.set(c.id, c);
      setChannels([...map.values()]);
    });
  }, [user?.id]); // eslint-disable-line
  useEffect(load, [load]);
  const slow = useSlow(!!user && channels === null);
  const categories = useMemo(() => ['All', ...new Set((channels || []).map((c) => c.category).filter(Boolean))], [channels]);
  const needle = q.trim().toLowerCase();
  const results = (channels || []).filter((c) => (category === 'All' || c.category === category)
    && (!needle || c.name.toLowerCase().includes(needle) || String(c.channelNumber ?? '').includes(needle)
      || (c.description || '').toLowerCase().includes(needle)
      || (c.shows || []).some((s) => s.title?.toLowerCase().includes(needle))
      || [c.schedule?.now, c.schedule?.next].some((e) => entryShow(e)?.title?.toLowerCase().includes(needle))));
  const remember = (term) => {
    const t = term.trim(); if (!t) return;
    const next = [t, ...recent.filter((x) => x.toLowerCase() !== t.toLowerCase())].slice(0, 6);
    setRecent(next); try { localStorage.setItem('stb_recent_searches', JSON.stringify(next)); } catch {}
  };
  const voice = () => {
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Rec) return;
    const rec = new Rec(); rec.lang = 'en-GB'; setListening(true);
    rec.onresult = (e) => { const text = e.results?.[0]?.[0]?.transcript || ''; setQ(text); remember(text); };
    rec.onend = () => setListening(false); rec.onerror = () => setListening(false); rec.start();
  };
  if (!user) return <main className="page narrow center page-in"><EmptyState title="Search Telnexa" text="Login to search your channels and shows." actionTo="/login" actionLabel="Login" /></main>;
  const open = (c) => {
    remember(q); haptic(14);
    try { localStorage.setItem('stb_phone_tv', JSON.stringify({ channelId: c.id, showId: entryShow(c.schedule?.now)?.id || c.shows?.[0]?.id, mode: 'live' })); } catch {}
    navigate('/watch');
  };
  return (
    <main className="page page-in search-page-v106">
      <div className="page-head section-head"><div><p className="eyebrow"><Icon d={I.search} size={14} /> Search</p>
        <h1>Find something to watch</h1><p className="muted">Channels, shows and channel numbers — results update as you type.</p></div></div>
      <form className="search-hero-v106" onSubmit={(e) => { e.preventDefault(); remember(q); setParams(q ? { q } : {}); }}>
        <label className="guide-search search-big-v106"><Icon d={I.search} size={21} />
          <input autoFocus aria-label="Search channels and shows" placeholder="Try “bhajan”, “movie” or 101…" value={q}
            onChange={(e) => setQ(e.target.value)} />
          {q && <button type="button" aria-label="Clear search" onClick={() => setQ('')}><Icon d={I.x} size={16} /></button>}
        </label>
        {(window.SpeechRecognition || window.webkitSpeechRecognition) && (
          <button type="button" className={`btn btn-glass search-voice ${listening ? 'on' : ''}`} onClick={voice} aria-pressed={listening}>
            <Icon d={I.mic} /> {listening ? 'Listening…' : 'Voice'}
          </button>
        )}
      </form>
      {recent.length > 0 && !q && <div className="search-chips" aria-label="Recent searches"><span>Recent</span>
        {recent.map((r) => <button key={r} type="button" onClick={() => setQ(r)}>{r}</button>)}</div>}
      <div className="search-chips" role="group" aria-label="Categories">
        {categories.map((c) => <button key={c} type="button" className={category === c ? 'on' : ''} aria-pressed={category === c} onClick={() => setCategory(c)}>{c}</button>)}
      </div>
      {channels === null ? <><div className="skeleton-cards" aria-busy="true">{[0,1,2,3,4,5].map((i) => <div key={i} className="skeleton-channel-card"><Sk className="skeleton-card-poster" /><Sk className="skeleton-line w80" /></div>)}</div><SlowNotice show={slow} onRetry={load} /></>
        : results.length ? <div className="search-results-v106">{results.map((c) => <ChannelCard106 key={c.id} channel={c}
            favourite={favourites.includes(c.id)} onFavourite={(id) => setFavourites(toggleFavourite(id).favourites)} onOpen={open}
            badge={c.premiumOnly ? 'Premium' : c.featured ? 'Featured' : ''} />)}</div>
          : <EmptyState title="Nothing found" text={`No channel or show matches “${q || category}”. Try another word or category.`}
              onAction={() => { setQ(''); setCategory('All'); }} actionLabel="Clear search" />}
    </main>
  );
}
export function StudioTabs({ tab, setTab }) {
  const tabs = [['shows', 'Shows'], ['ai', 'AI'], ['schedule', 'Schedule'], ['settings', 'Settings']];
  return (
    <div className="studio-tabs-v106" role="tablist" aria-label="Studio sections">
      {tabs.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id}
        className={tab === id ? 'on' : ''} onClick={() => { setTab(id); haptic(8); }}>{label}</button>)}
    </div>
  );
}
export function applyAccessibility() {
  try {
    const p = JSON.parse(localStorage.getItem('stb_accessibility') || '{}');
    document.documentElement.dataset.textSize = ['normal', 'large', 'xl'].includes(p.textSize) ? p.textSize : 'normal';
    document.documentElement.dataset.contrast = p.contrast ? 'high' : 'normal';
  } catch {}
}
export function AccessibilityPanel() {
  const [prefs, setPrefs] = useState(() => { try { return JSON.parse(localStorage.getItem('stb_accessibility') || '{}'); } catch { return {}; } });
  const save = (next) => { setPrefs(next); try { localStorage.setItem('stb_accessibility', JSON.stringify(next)); } catch {} applyAccessibility(); };
  return (
    <section className="panel accessibility-panel" aria-label="Accessibility">
      <h2>Accessibility</h2>
      <div className="pref-row"><span><span className="pref-label">Text size</span><small>Larger text across Telnexa on this device.</small></span>
        <span className="seg" role="group" aria-label="Text size">
          {[['normal', 'Normal'], ['large', 'Large'], ['xl', 'Extra large']].map(([v, label]) => (
            <button key={v} type="button" className={(prefs.textSize || 'normal') === v ? 'on' : ''} aria-pressed={(prefs.textSize || 'normal') === v}
              onClick={() => save({ ...prefs, textSize: v })}>{label}</button>))}
        </span></div>
      <label className="pref-row"><span><span className="pref-label">High contrast</span><small>Stronger text, borders and focus outlines.</small></span>
        <span className="switch"><input type="checkbox" checked={!!prefs.contrast} aria-label="High contrast"
          onChange={(e) => save({ ...prefs, contrast: e.target.checked })} /><i aria-hidden="true" /></span></label>
      <p className="muted small">Keyboard / TV navigation: Tab moves, Enter opens, arrow keys move in the Guide and TV channel/volume controls.</p>
    </section>
  );
}
export function PullRefresh() {
  const [pull, setPull] = useState(0); const start = useRef(null);
  useEffect(() => {
    const onStart = (e) => { if (window.scrollY <= 0) start.current = e.touches?.[0]?.clientY ?? null; };
    const onMove = (e) => {
      if (start.current == null || window.scrollY > 0) return;
      const d = (e.touches?.[0]?.clientY ?? start.current) - start.current;
      setPull(d > 12 ? Math.min(96, d * 0.55) : 0);
    };
    const onEnd = () => {
      if (pull > 52) { haptic(16); window.dispatchEvent(new CustomEvent('stb-pull-refresh')); }
      start.current = null; setPull(0);
    };
    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchmove', onMove, { passive: true });
    window.addEventListener('touchend', onEnd, { passive: true });
    return () => { window.removeEventListener('touchstart', onStart); window.removeEventListener('touchmove', onMove); window.removeEventListener('touchend', onEnd); };
  }, [pull]);
  if (!pull) return null;
  return <div className="pull-refresh-v106" style={{ transform: `translate(-50%, ${pull - 44}px)` }} role="status">
    <Icon d={I.refresh} size={17} /> {pull > 52 ? 'Release to refresh' : 'Pull to refresh'}</div>;
}
export const hasToken = () => !!getToken();
