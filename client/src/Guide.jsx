import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, getSocket } from './api.js';
import { loadPrefs, toggleFavourite, removeProgress, haptic } from './mobilePrefs.js';
import { trackEvent } from './v6.js';
import { useGlobalSettings } from './globalConfig.js';
import { ChannelBell } from './AiV10.jsx';
import { EmptyState, PageSkeleton } from './UiV106.jsx';
import { CricketCard, LiveScoreStrip } from './V109.jsx';

/**
 * v7 advanced guide — organised for desktop/TV and mobile:
 *  - Day selector: past 7 days (catch-up), today, tomorrow
 *  - On now / Starting soon / Catch-up highlights strips
 *  - Desktop: professional EPG grid, sticky channel column, 30-minute
 *    ruler, now-line, duration-sized blocks with posters + badges,
 *    category colours, density toggle, jump-to-now, keyboard nav
 *  - Mobile: channel cards with now/next/later, day chips, filters,
 *    catch-up badges, tap -> detail sheet
 *  - Programme detail: Watch live / Catch up / Send to TV / Remind
 */

const Icon = ({ d, size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d.split('|').map((p, i) => <path key={i} d={p} />)}
  </svg>
);
const I = {
  play: 'M7 4l13 8-13 8z',
  bell: 'M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8|M10 21a2 2 0 0 0 4 0',
  heart: 'M12 20s-7-4.3-9.3-8.6C1 8 3 4.5 6.6 4.5c2 0 3.4 1.1 4.4 2.6l1 1.5 1-1.5c1-1.5 2.4-2.6 4.4-2.6C21 4.5 23 8 21.3 11.4 19 15.7 12 20 12 20z',
  search: 'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12z|M20 20l-3.8-3.8',
  x: 'M6 6l12 12|M18 6L6 18',
  tv: 'M3 5h18v12H3z|M9 21h6',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z|M12 7v5l3 2',
  restart: 'M3 12a9 9 0 1 0 3-6.7L3 8|M3 3v5h5',
  guide: 'M4 5h16v14H4z|M4 10h16|M9 10v9',
};

const CATEGORY_COLOURS = {
  News: '#38bdf8', Movies: '#a78bfa', Music: '#f472b6', Kids: '#fbbf24',
  Sports: '#34d399', Comedy: '#fb923c', Drama: '#818cf8',
  Documentary: '#2dd4bf', Devotional: '#facc15', Education: '#60a5fa',
  Food: '#f87171', Travel: '#4ade80', Tech: '#22d3ee', Gaming: '#e879f9',
  Lifestyle: '#fda4af', General: '#94a3b8',
};
const catColour = (cat) => CATEGORY_COLOURS[cat] || '#94a3b8';

const fmtTime = (iso) => (iso
  ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');
const fmtRange = (p) => `${fmtTime(p.startsAt)}–${fmtTime(p.endsAt)}`;
const fmtDay = (iso) => new Date(iso).toLocaleDateString('en-GB', {
  weekday: 'short', day: 'numeric', month: 'short',
});
const posterOf = (show) => show?.posterUrl || show?.poster_url || show?.thumbnail
  || (show?.youtubeVideoId ? `https://i.ytimg.com/vi/${show.youtubeVideoId}/mqdefault.jpg` : '');
const isViewOnly = (c) => !!(c?.viewOnly || c?.subscribed);
const progressOf = (p, now) => {
  const start = new Date(p.startsAt).getTime();
  const end = new Date(p.endsAt).getTime();
  if (end <= start) return 0;
  return Math.min(1, Math.max(0, (now - start) / (end - start)));
};

function ChannelLogo({ channel, size = 40 }) {
  const [broken, setBroken] = useState(false);
  const logo = channel?.logoUrl || channel?.logo_url;
  if (logo && !broken) {
    return <img className="guide-logo" src={logo} alt="" width={size} height={size}
      style={{ width: size, height: size }} onError={() => setBroken(true)} />;
  }
  return (
    <span className="guide-logo guide-logo--fallback" style={{ width: size, height: size }}>
      {(channel?.name || '?').slice(0, 1).toUpperCase()}
    </span>
  );
}

function Badges({ programme }) {
  return (
    <span className="prog-badges">
      {programme.status === 'live' && <span className="prog-badge live">LIVE</span>}
      {programme.status === 'past' && programme.catchUpAvailable
        && <span className="prog-badge catchup">CATCH-UP</span>}
      {programme.isNew && <span className="prog-badge new">NEW</span>}
      {programme.source === 'pinned' && <span className="prog-badge pinned">PINNED</span>}
      {programme.seriesFlow && (
        <span className="prog-badge series-flow" title={`${programme.seriesFlow.series} — next episode tomorrow at ${programme.seriesFlow.slotTime}`}>
          📺 {programme.seriesFlow.label} · Daily {programme.seriesFlow.slotTime} · Tomorrow {programme.seriesFlow.tomorrowLabel}
        </span>
      )}
      {programme.category && programme.category !== 'General' && (
        <span className="prog-badge cat" style={{ '--cat': catColour(programme.category) }}>
          {programme.category}
        </span>
      )}
    </span>
  );
}

export default function GuidePage({ user }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [data, setData] = useState(() => {
    try { const c = JSON.parse(localStorage.getItem('stb_cache_/api/epg?dayOffset=0') || localStorage.getItem('stb_cache_/api/epg') || 'null'); return c?.data || null; } catch { return null; }
  });
  const [dayOffset, setDayOffset] = useState(0);
  const [query, setQuery] = useState(params.get('q') || '');
  const [filter, setFilter] = useState('all');
  const [category, setCategory] = useState('all');
  const globalSettings = useGlobalSettings();
  const [density, setDensity] = useState(() => {
    try { return localStorage.getItem('stb_guide_density') || 'comfortable'; } catch { return 'comfortable'; }
  });
  useEffect(() => {
    // Admin default density until the user picks their own.
    try {
      if (!localStorage.getItem('stb_guide_density')) {
        setDensity(globalSettings.defaults.guideDensity || 'comfortable');
      }
    } catch { /* ignore */ }
  }, [globalSettings.defaults.guideDensity]);
  const [selected, setSelected] = useState(null); // { channel, programme }
  const [favourites, setFavourites] = useState(() => loadPrefs().favourites);
  const [expanded, setExpanded] = useState({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [clock, setClock] = useState(() => new Date());
  const gridRef = useRef(null);
  const scrolledRef = useRef(false);
  const tvId = (() => {
    try { return localStorage.getItem('stb_remote_tv') || ''; } catch { return ''; }
  })();

  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 30000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => { setQuery(params.get('q') || ''); }, [params]);

  const load = useCallback((offset) => {
    setLoading(true);
    // v11.4.5 SWR: cached guide instantly, fresh guide replaces it.
    api(`/api/epg?dayOffset=${offset}`, {
      swr: true,
      onUpdate: (d) => { setData(d); setError(''); },
    })
      .then((d) => { setData(d); setError(''); })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { if (user) load(dayOffset); }, [user, dayOffset, load]);
  useEffect(() => {
    if (!user || dayOffset !== 0) return undefined;
    // v11.4.5: no polling while the tab is hidden.
    const t = setInterval(() => { if (!document.hidden) load(0); }, 60000);
    return () => clearInterval(t);
  }, [user, dayOffset, load]);

  const channels = (Array.isArray(data?.channels) ? data.channels : []).filter(Boolean);
  const categories = useMemo(() => {
    const set = new Set();
    for (const c of channels) {
      if (c.category) set.add(c.category);
      for (const p of c.programmes || []) if (p.category) set.add(p.category);
    }
    return [...set].sort();
  }, [channels]);

  const q = query.trim().toLowerCase();
  const visible = channels
    .filter((c) => filter === 'all'
      || (filter === 'favourites' ? favourites.includes(c.id)
        : filter === 'store' ? isViewOnly(c) : !isViewOnly(c)))
    .filter((c) => category === 'all' || c.category === category
      || (c.programmes || []).some((p) => p.category === category))
    .filter((c) => !q || c.name.toLowerCase().includes(q)
      || String(c.channelNumber ?? '').includes(q)
      || (c.programmes || []).some((p) => p.show?.title?.toLowerCase().includes(q))
      || (c.shows || []).some((s) => s.title?.toLowerCase().includes(q)));

  const pxPerHour = density === 'compact' ? 144 : 224;
  const timelineWidth = pxPerHour * 24;
  const dayStart = useMemo(() => {
    const d = new Date(clock);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + dayOffset);
    return d;
  }, [clock, dayOffset]);
  const xFor = (iso) => ((new Date(iso) - dayStart) / 3600000) * pxPerHour;
  const nowX = ((clock - dayStart) / 3600000) * pxPerHour;

  const jumpToNow = useCallback(() => {
    const el = gridRef.current;
    if (el) el.scrollTo({ left: Math.max(0, nowX - 260), behavior: 'smooth' });
  }, [nowX]);
  useEffect(() => {
    if (dayOffset === 0 && data && !scrolledRef.current) {
      scrolledRef.current = true;
      const el = gridRef.current;
      if (el) el.scrollLeft = Math.max(0, nowX - 260);
    }
    if (dayOffset !== 0) scrolledRef.current = false;
  }, [data, dayOffset, nowX]);

  if (!user) {
    return (
      <main className="page narrow center page-in"><LiveScoreStrip surface="guide" />
        <div className="auth-card login-gate">
          <span className="logo-mark big"><Icon d={I.guide} size={26} /></span>
          <h1>TV guide</h1>
          <p className="muted">Login to see what is on, catch up on the last 7 days, and set reminders.</p>
          <ul className="gate-points"><li>Now &amp; next</li><li>7-day catch-up</li><li>Reminders</li></ul>
          <div className="login-gate-actions">
            <Link className="btn btn-primary btn-lg full" to="/login?next=%2Fguide">Login</Link>
            <Link className="btn btn-glass btn-lg full" to="/store">Browse public channels</Link>
          </div>
        </div>
      </main>
    );
  }

  const personalWatch = (channel, programme, catchUp = false) => {
    trackEvent('channel_view', { channelId: channel.id, showId: programme.showId });
    if (catchUp) removeProgress(programme.showId);
    // Watch live joins the broadcast (locked, like TV); Catch up /
    // Watch from start is personal seekable viewing.
    const liveShowId = channel.schedule?.now?.show?.id
      || (channel.programmes || []).find((x) => x.status === 'live')?.showId;
    try {
      localStorage.setItem('stb_phone_tv', JSON.stringify({
        channelId: channel.id,
        showId: catchUp ? programme.showId : (liveShowId || programme.showId),
        mode: catchUp ? 'catchup' : 'live',
        catchUp, startsAt: programme.startsAt,
      }));
    } catch { /* ignore */ }
    setSelected(null);
    navigate('/watch');
  };
  const sendToTv = async (channel, programme) => {
    setError(''); setNotice('');
    if (!tvId) {
      setError('Pair a TV first on the Remote page, then send programmes to it from here.');
      return;
    }
    try {
      if (programme.status === 'past') { // live = join at offset; past = catch-up from start
        await api('/api/catchup/play', {
          method: 'POST',
          body: {
            channelId: channel.id, showId: programme.showId,
            startsAt: programme.startsAt, tvId,
          },
        });
        setNotice(`Catch-up sent to TV: ${programme.show.title}`);
      } else {
        getSocket().emit('remote:command',
          { tvId, command: { type: 'selectChannel', channelId: channel.id } },
          (ack) => {
            if (ack && !ack.ok) setError(ack.error);
            else setNotice(`TV switched to ${channel.channelNumber ?? ''} ${channel.name}`.trim());
          });
      }
      setSelected(null);
    } catch (err) { setError(err.message); }
  };
  const catchUpHere = async (channel, programme) => {
    setError('');
    try {
      await api('/api/catchup/play', {
        method: 'POST',
        body: { channelId: channel.id, showId: programme.showId, startsAt: programme.startsAt },
      });
      personalWatch(channel, programme, true);
    } catch (err) { setError(err.message); }
  };
  const remind = async (channel, programme) => {
    setError(''); setNotice('');
    try {
      await api('/api/reminders', {
        method: 'POST', body: { showId: programme.showId, minutesBefore: 15 },
      });
      setNotice(`Reminder set: ${programme.show.title} on ${channel.name}, 15 minutes before.`);
      setSelected(null);
    } catch (err) { setError(err.message); }
  };
  const openProgramme = (channel, programme) => {
    haptic(10);
    setSelected({ channel, programme });
  };

  const onNow = dayOffset === 0
    ? channels.map((c) => ({
      channel: c,
      programme: (c.programmes || []).find((p) => p.status === 'live'),
    })).filter((x) => x.programme)
    : [];
  const startingSoon = dayOffset === 0
    ? channels.flatMap((c) => (c.programmes || [])
      .filter((p) => p.status === 'upcoming'
        && new Date(p.startsAt) - clock < 2 * 3600000)
      .slice(0, 1)
      .map((programme) => ({ channel: c, programme })))
      .sort((a, b) => new Date(a.programme.startsAt) - new Date(b.programme.startsAt))
      .slice(0, 10)
    : [];
  const highlights = dayOffset === 0 ? (data?.catchUpHighlights || []) : [];

  const stripCard = ({ channel, programme }, kind) => (
    <button key={`${channel.id}-${programme.id}-${kind}`} type="button" className="guide-strip-card"
      onClick={() => openProgramme(channel, programme)}>
      {posterOf(programme.show)
        ? <img src={posterOf(programme.show)} alt="" loading="lazy"
            onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
        : <span className="guide-strip-noimg"><Icon d={I.play} size={22} /></span>}
      <span className="guide-strip-meta">
        <strong>{programme.show.title}</strong>
        <small>{channel.channelNumber ?? ''} {channel.name} · {fmtRange(programme)}</small>
        <Badges programme={programme} />
        {programme.status === 'live' && (
          <span className="epg-progress"><i style={{ width: `${Math.round(progressOf(programme, clock) * 100)}%` }} /></span>
        )}
      </span>
    </button>
  );

  const gridKeyDown = (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    const items = [...(gridRef.current?.querySelectorAll('[data-prog]') || [])];
    const idx = items.indexOf(document.activeElement);
    if (idx < 0) return;
    e.preventDefault();
    const current = items[idx];
    const row = Number(current.dataset.row || 0);
    let target = null;
    if (e.key === 'ArrowRight') target = items[idx + 1];
    if (e.key === 'ArrowLeft') target = items[idx - 1];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const wantRow = row + (e.key === 'ArrowDown' ? 1 : -1);
      const inRow = items.filter((el) => Number(el.dataset.row || 0) === wantRow);
      if (inRow.length) {
        const cx = current.getBoundingClientRect().left;
        target = inRow.reduce((best, el) => (
          Math.abs(el.getBoundingClientRect().left - cx)
            < Math.abs(best.getBoundingClientRect().left - cx) ? el : best
        ), inRow[0]);
      }
    }
    if (target) {
      target.focus();
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };

  const mobileProgrammes = (channel) => {
    const list = channel.programmes || [];
    if (dayOffset === 0) {
      const from = clock.getTime() - 3 * 3600000;
      const relevant = list.filter((p) => new Date(p.endsAt).getTime() > from);
      return relevant.length ? relevant : list.slice(-6);
    }
    return list;
  };

  return (
    <main className="page guide-page guide-v7">
      <div className="page-head section-head">
        <div>
          <p className="eyebrow"><Icon d={I.guide} size={14} /> TV guide · Catch-up · 24/7</p>
          <h1>What’s on</h1>
          <p className="muted">Past 7 days on catch-up, today live, tomorrow planned.</p>
        </div>
        <span className="live-clock"><Icon d={I.clock} size={17} /> {fmtTime(clock.toISOString())}
          <small>{clock.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</small>
        </span>
      </div>
      <LiveScoreStrip surface="guide" />

      <div className="guide-days" role="tablist" aria-label="Guide day">
        {(data?.days || []).map((d) => (
          <button key={d.offset} role="tab" aria-selected={dayOffset === d.offset}
            className={`guide-day-chip ${dayOffset === d.offset ? 'on' : ''}`}
            onClick={() => { setDayOffset(d.offset); setSelected(null); haptic(10); }}>
            <strong>{d.label}</strong>
            <small>{d.catchUp ? 'Catch-up' : d.offset === 0 ? 'Live' : 'Tomorrow'}</small>
          </button>
        ))}
      </div>

      <div className="guide-tools">
        <label className="guide-search">
          <Icon d={I.search} size={16} />
          <input aria-label="Search guide" placeholder="Search channels or shows…"
            value={query} onChange={(e) => setQuery(e.target.value)} />
          {query && (
            <button type="button" aria-label="Clear search" onClick={() => setQuery('')}>
              <Icon d={I.x} size={14} />
            </button>
          )}
        </label>
        <div className="seg" role="group" aria-label="Filter channels">
          {[['all', 'All'], ['favourites', '♥ Favourites'], ['mine', 'My channels'], ['store', 'From Store']]
            .map(([v, label]) => (
              <button key={v} className={filter === v ? 'on' : ''} aria-pressed={filter === v}
                onClick={() => setFilter(v)}>{label}</button>
            ))}
        </div>
        {dayOffset === 0 && (
          <button type="button" className="btn btn-glass btn-sm guide-jump-now" onClick={jumpToNow}>
            Jump to now
          </button>
        )}
        <div className="seg guide-density" role="group" aria-label="Guide density">
          {[['comfortable', 'Comfortable'], ['compact', 'Compact']].map(([v, label]) => (
            <button key={v} className={density === v ? 'on' : ''} aria-pressed={density === v}
              onClick={() => {
                setDensity(v);
                try { localStorage.setItem('stb_guide_density', v); } catch { /* ignore */ }
              }}>{label}</button>
          ))}
        </div>
      </div>
      {categories.length > 1 && (
        <div className="guide-cats" role="group" aria-label="Filter by category">
          <button type="button" className={category === 'all' ? 'on' : ''}
            onClick={() => setCategory('all')}>All categories</button>
          {categories.map((cat) => (
            <button key={cat} type="button" className={category === cat ? 'on' : ''}
              style={{ '--cat': catColour(cat) }} onClick={() => setCategory(cat)}>
              <i />{cat}
            </button>
          ))}
        </div>
      )}

      {error && <p className="error banner" role="alert">{error}</p>}
      {notice && <p className="notice banner" role="status">{notice}</p>}
      {dayOffset < 0 && (
        <p className="notice banner">Catch-up day — tap any programme to watch it from the start.
          Programmes stay available for 7 days after they air.</p>
      )}

      {onNow.length > 0 && (
        <section className="guide-strip" aria-label="On now">
          <h2><span className="live-dot" /> On now</h2>
          <div className="guide-strip-scroll">{onNow.map((x) => stripCard(x, 'now'))}</div>
        </section>
      )}
      {startingSoon.length > 0 && (
        <section className="guide-strip" aria-label="Starting soon">
          <h2>Starting soon</h2>
          <div className="guide-strip-scroll">{startingSoon.map((x) => stripCard(x, 'soon'))}</div>
        </section>
      )}
      {highlights.length > 0 && (
        <section className="guide-strip" aria-label="Catch-up highlights">
          <h2>Catch-up highlights <small>last 7 days</small></h2>
          <div className="guide-strip-scroll">
            {highlights.map((p) => {
              const channel = channels.find((c) => c.id === p.channelId)
                || { id: p.channelId, name: p.channelName, channelNumber: p.channelNumber };
              return stripCard({ channel, programme: p }, 'catchup');
            })}
          </div>
        </section>
      )}

      {loading && !data ? <PageSkeleton variant="guide" label="Loading your guide" /> : (
        <>
          {/* -------- desktop / TV EPG grid -------- */}
          <div className={`epg-grid-wrap density-${density}`} ref={gridRef}
            onKeyDown={gridKeyDown} aria-label="Programme grid">
            <div className="epg-grid" style={{ width: 248 + timelineWidth }}>
              <div className="epg-grid-head">
                <div className="epg-grid-corner">Channel</div>
                <div className="epg-ruler" style={{ width: timelineWidth }}>
                  {Array.from({ length: 48 }, (_, i) => (
                    <span key={i} className={`epg-slot ${i % 2 === 0 ? 'hour' : 'half'}`}
                      style={{ left: i * (pxPerHour / 2), width: pxPerHour / 2 }}>
                      {i % 2 === 0 ? `${String(i / 2).padStart(2, '0')}:00` : ''}
                    </span>
                  ))}
                  {dayOffset === 0 && (
                    <span className="epg-nowline" style={{ left: nowX }}>
                      <em>{fmtTime(clock.toISOString())}</em>
                    </span>
                  )}
                </div>
              </div>
              {visible.length === 0 && (
                <EmptyState title="No channels match" text={q ? `Nothing matches “${query}”. Try another search or filter.` : 'Try another filter, or add channels from the Store.'} actionTo="/store" actionLabel="Browse Store" />
              )}
              {visible.map((channel, rowIdx) => (
                <div key={channel.id} className="epg-grid-row">
                  <div className="epg-grid-chan">
                    <span className="epg-num">{channel.channelNumber ?? '–'}</span>
                    <ChannelLogo channel={channel} size={38} />
                    <span className="guide-name">{channel.name}
                      <small>
                        {channel.mode === 'auto' ? '24/7 auto' : channel.category || channel.description || ''}
                        {isViewOnly(channel) ? ' · View only' : ''}
                      </small>
                    </span>
                    <button type="button"
                      className={`fav-btn ${favourites.includes(channel.id) ? 'on' : ''}`}
                      aria-label={`${favourites.includes(channel.id) ? 'Remove' : 'Add'} ${channel.name} ${favourites.includes(channel.id) ? 'from' : 'to'} favourites`}
                      aria-pressed={favourites.includes(channel.id)}
                      onClick={() => setFavourites(toggleFavourite(channel.id).favourites)}>
                      <Icon d={I.heart} size={16} />
                    </button>
                    <ChannelBell channelId={channel.id} channelName={channel.name} />
                  </div>
                  <div className="epg-track" style={{ width: timelineWidth }}>
                    {dayOffset === 0 && <span className="epg-nowline" style={{ left: nowX }} />}
                    {(channel.programmes || []).map((programme) => {
                      const left = Math.max(0, xFor(programme.startsAt));
                      const width = Math.max(34, xFor(programme.endsAt) - xFor(programme.startsAt) - 4);
                      return (
                        <button key={programme.id} type="button" data-prog data-row={rowIdx}
                          className={`epg-block status-${programme.status}`}
                          style={{
                            left, width, '--cat': catColour(programme.category),
                          }}
                          title={`${programme.show.title} · ${fmtRange(programme)}`}
                          onClick={() => openProgramme(channel, programme)}>
                          {width > 190 && posterOf(programme.show) && (
                            <img src={posterOf(programme.show)} alt="" loading="lazy"
                              onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                          )}
                          <span className="epg-block-text">
                            <strong>{programme.show.title}</strong>
                            <small>{fmtRange(programme)}</small>
                            <Badges programme={programme} />
                          </span>
                          {programme.status === 'live' && (
                            <span className="epg-block-progress">
                              <i style={{ width: `${Math.round(progressOf(programme, clock) * 100)}%` }} />
                            </span>
                          )}
                        </button>
                      );
                    })}
                    {!(channel.programmes || []).length && (
                      <span className="epg-track-empty">Nothing scheduled this day</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* -------- mobile channel cards -------- */}
          <div className="guide-mobile">
            {visible.length === 0 && (
              <EmptyState title="No channels match" text={q ? `Nothing matches “${query}”. Try another search or filter.` : 'Try another filter, or add channels from the Store.'} actionTo="/store" actionLabel="Browse Store" />
            )}
            {visible.map((channel) => {
              const list = mobileProgrammes(channel);
              const isOpen = !!expanded[channel.id];
              const shown = isOpen ? list : list.slice(0, 7);
              return (
                <article key={channel.id} className="guide-card">
                  <header className="guide-card-head">
                    <span className="epg-num">{channel.channelNumber ?? '–'}</span>
                    <ChannelLogo channel={channel} size={40} />
                    <span className="guide-name">{channel.name}
                      <small>{channel.mode === 'auto' ? '24/7 auto programming'
                        : channel.category || channel.description || ''}
                        {isViewOnly(channel) ? ' · View only' : ''}</small>
                    </span>
                    <button type="button"
                      className={`fav-btn ${favourites.includes(channel.id) ? 'on' : ''}`}
                      aria-label={`${favourites.includes(channel.id) ? 'Remove' : 'Add'} ${channel.name} ${favourites.includes(channel.id) ? 'from' : 'to'} favourites`}
                      aria-pressed={favourites.includes(channel.id)}
                      onClick={() => setFavourites(toggleFavourite(channel.id).favourites)}>
                      <Icon d={I.heart} size={17} />
                    </button>
                    <ChannelBell channelId={channel.id} channelName={channel.name} />
                  </header>
                  <div className="guide-card-list">
                    {shown.map((programme) => (
                      <button key={programme.id} type="button"
                        className={`guide-card-prog status-${programme.status}`}
                        style={{ '--cat': catColour(programme.category) }}
                        onClick={() => openProgramme(channel, programme)}>
                        <span className="guide-card-time">{fmtTime(programme.startsAt)}</span>
                        {posterOf(programme.show) && (
                          <img src={posterOf(programme.show)} alt="" loading="lazy"
                            onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                        )}
                        <span className="guide-card-text">
                          <strong>{programme.show.title}</strong>
                          <small>{fmtRange(programme)}
                            {programme.status === 'live' ? ' · on now' : ''}
                            {programme.status === 'past' && programme.catchUpAvailable
                              ? ` · catch-up until ${fmtDay(programme.catchUpUntil)}` : ''}
                          </small>
                          <Badges programme={programme} />
                          {programme.status === 'live' && (
                            <span className="epg-progress">
                              <i style={{ width: `${Math.round(progressOf(programme, clock) * 100)}%` }} />
                            </span>
                          )}
                        </span>
                      </button>
                    ))}
                    {!list.length && <p className="muted small">Nothing scheduled this day.</p>}
                  </div>
                  {list.length > 7 && (
                    <button type="button" className="btn btn-glass btn-sm full"
                      aria-expanded={isOpen}
                      onClick={() => setExpanded({ ...expanded, [channel.id]: !isOpen })}>
                      {isOpen ? 'Show less' : `Show all ${list.length} programmes`}
                    </button>
                  )}
                </article>
              );
            })}
          </div>
        </>
      )}

      {/* -------- programme detail sheet -------- */}
      {selected && (
        <div className="prog-sheet-backdrop" role="presentation"
          onClick={() => setSelected(null)}>
          <section className="prog-sheet" role="dialog" aria-modal="true"
            aria-label={selected.programme.show.title}
            onClick={(e) => e.stopPropagation()}>
            <button type="button" className="prog-sheet-close" aria-label="Close"
              onClick={() => setSelected(null)}><Icon d={I.x} size={18} /></button>
            {posterOf(selected.programme.show) && (
              <img className="prog-sheet-poster" src={posterOf(selected.programme.show)} alt=""
                onError={(e) => { e.currentTarget.style.display = 'none'; }} />
            )}
            <p className="eyebrow">
              {selected.channel.channelNumber ?? ''} {selected.channel.name}
              {selected.channel.mode === 'auto' ? ' · 24/7' : ''}
            </p>
            <h2>{selected.programme.show.title}</h2>
            <p className="prog-sheet-meta">
              {fmtDay(selected.programme.startsAt)} · {fmtRange(selected.programme)}
              {selected.programme.category ? ` · ${selected.programme.category}` : ''}
              {selected.programme.durationEstimated ? ' · duration estimated' : ''}
            </p>
            <Badges programme={selected.programme} />
            {(selected.programme.show.description || selected.channel.description) && (
              <p className="muted">{selected.programme.show.description || selected.channel.description}</p>
            )}
            {selected.programme.status === 'live' && (
              <span className="epg-progress big">
                <i style={{ width: `${Math.round(progressOf(selected.programme, clock) * 100)}%` }} />
              </span>
            )}
            {selected.programme.catchUpAvailable && (
              <p className="muted small">
                Catch-up available until {fmtDay(selected.programme.catchUpUntil)}.
              </p>
            )}
            <div className="prog-sheet-actions">
              {selected.programme.status === 'live' && (
                <>
                  <button type="button" className="btn btn-primary"
                    onClick={() => personalWatch(selected.channel, selected.programme)}>
                    <Icon d={I.play} size={16} /> Watch live
                  </button>
                  <button type="button" className="btn btn-glass"
                    onClick={() => catchUpHere(selected.channel, selected.programme)}>
                    <Icon d={I.restart} size={16} /> Watch from start
                  </button>
                </>
              )}
              {selected.programme.status === 'past' && selected.programme.catchUpAvailable && (
                <button type="button" className="btn btn-primary"
                  onClick={() => catchUpHere(selected.channel, selected.programme)}>
                  <Icon d={I.play} size={16} /> Catch up
                </button>
              )}
              {selected.programme.status !== 'upcoming' && (
                <button type="button" className="btn btn-glass"
                  onClick={() => sendToTv(selected.channel, selected.programme)}>
                  <Icon d={I.tv} size={16} /> Send to TV
                </button>
              )}
              {selected.programme.status === 'upcoming' && (
                <>
                  <button type="button" className="btn btn-primary"
                    onClick={() => remind(selected.channel, selected.programme)}>
                    <Icon d={I.bell} size={16} /> Remind me
                  </button>
                  <button type="button" className="btn btn-glass"
                    onClick={() => personalWatch(selected.channel, selected.programme)}>
                    <Icon d={I.play} size={16} /> Watch channel now
                  </button>
                </>
              )}
            </div>
            {!tvId && selected.programme.status !== 'upcoming' && (
              <p className="muted small">Tip: pair a TV on the Remote page to send programmes straight to it.</p>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
