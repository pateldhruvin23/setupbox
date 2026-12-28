import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from './api.js';
import ShareMenu from './ShareMenu.jsx';
import { trackEvent } from './v6.js';

/**
 * Public channel page /c/:code — works logged out.
 * Data: GET /api/share/:code/data. Adding requires an account; the
 * login redirect preserves the return path (and the add intent).
 */
const Icon = ({ d, size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d.split('|').map((p, i) => <path key={i} d={p} />)}
  </svg>
);
const I = {
  tv: 'M3 5h18v12H3z|M9 21h6',
  play: 'M7 4l13 8-13 8z',
  plus: 'M12 5v14|M5 12h14',
  check: 'M4 12.5l5 5L20 6.5',
  spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
};
const posterOf = (sh) => sh?.poster_url || sh?.posterUrl || sh?.thumbnail || sh?.poster
  || (sh?.youtubeVideoId ? `https://i.ytimg.com/vi/${sh.youtubeVideoId}/hqdefault.jpg` : '');
const fmtTime = (iso) => (iso
  ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');

export default function SharePage({ user }) {
  const { code = '' } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [added, setAdded] = useState(false);
  const autoTriedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError(null);
    api(`/api/share/${encodeURIComponent(code)}/data`, { token: '' })
      .then((d) => { if (!cancelled) setData(d); })
      .catch((e) => { if (!cancelled) setError(e); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [code]);

  const channel = data?.channel || data || null;
  const shows = data?.shows || channel?.shows || [];
  const nowEntry = data?.nowPlaying || data?.now || data?.schedule?.now || channel?.schedule?.now || null;
  const nowShow = nowEntry?.show || (nowEntry?.title ? nowEntry : null) || shows[0] || null;
  const nextEntry = data?.next || data?.schedule?.next || channel?.schedule?.next || null;
  const nextShow = nextEntry?.show || (nextEntry?.title ? nextEntry : null);
  const ownerName = channel?.ownerName || channel?.owner?.name || data?.owner?.name
    || data?.ownerName || 'a Telnexa user';
  const heroPoster = posterOf(nowShow) || shows.map(posterOf).find(Boolean) || '';
  const logoUrl = channel?.logoUrl || channel?.logo_url || '';
  const loginNext = `/login?next=${encodeURIComponent(`/c/${code}`)}`;

  const addToMine = useCallback(async () => {
    if (!user) {
      try { sessionStorage.setItem('stb_pending_add', code); } catch { /* ignore */ }
      navigate(loginNext);
      return;
    }
    setBusy(true); setError(null); setNotice('');
    try {
      try {
        await api('/api/channels/join', { method: 'POST', body: { shareCode: code, role: 'viewer' } });
      } catch (joinErr) {
        if (!channel?.id) throw joinErr;
        await api(`/api/store/${channel.id}/add`, { method: 'POST', body: {} });
      }
      setAdded(true);
      trackEvent('store_add', { channelId: channel?.id });
      setNotice(`“${channel?.name || 'Channel'}” is now in your line-up.`);
      try { sessionStorage.removeItem('stb_pending_add'); } catch { /* ignore */ }
    } catch (err) {
      setError(err);
    } finally { setBusy(false); }
  }, [user, code, channel?.id, channel?.name, loginNext, navigate]);

  /* Returning from login with an add intent: finish the job once. */
  useEffect(() => {
    if (!user || !channel || added || autoTriedRef.current) return;
    let pending = '';
    try { pending = sessionStorage.getItem('stb_pending_add') || ''; } catch { /* ignore */ }
    if (pending && pending.toUpperCase() === code.toUpperCase()) {
      autoTriedRef.current = true;
      addToMine();
    }
  }, [user, channel, added, code, addToMine]);

  const watch = () => {
    if (!user) {
      try { sessionStorage.setItem('stb_pending_add', code); } catch { /* ignore */ }
      navigate(loginNext);
      return;
    }
    try {
      localStorage.setItem('stb_phone_tv', JSON.stringify({
        channelId: channel?.id, showId: nowShow?.id,
      }));
    } catch { /* ignore */ }
    trackEvent('channel_view', { channelId: channel?.id, showId: nowShow?.id });
    navigate('/tv');
  };

  if (loading) {
    return (
      <main className="page page-in share-page">
        <div className="skeleton skeleton-card share-hero-skeleton" aria-hidden="true" />
        <p className="muted">Loading channel…</p>
      </main>
    );
  }
  if (!channel || (error && !data)) {
    return (
      <main className="page narrow center page-in">
        <div className="auth-card">
          <span className="logo-mark big"><img src="/telnexa-icon.png" alt="Telnexa" style={{ width: 40, height: 40, borderRadius: 10 }} /></span>
          <h1>Channel not found</h1>
          <p className="muted">
            This share link may have expired or the code may have been changed
            by the owner. Ask them for a fresh link.
          </p>
          {error?.message && <p className="error small">{error.message}</p>}
          <Link className="btn btn-primary btn-lg full" to="/store">Browse the Channel Store</Link>
          <Link className="link" to="/">Go to Telnexa home</Link>
        </div>
      </main>
    );
  }

  return (
    <main className="page page-in share-page">
      <section className="share-hero">
        {heroPoster && (
          <img className="share-hero-bg" src={heroPoster} alt=""
            onError={(e) => { e.currentTarget.style.display = 'none'; }} />
        )}
        <div className="share-hero-shade" aria-hidden="true" />
        <div className="share-hero-copy">
          {logoUrl
            ? <img className="share-hero-logo" src={logoUrl} alt=""
                onError={(e) => { e.currentTarget.style.display = 'none'; }} />
            : <span className="share-hero-logo share-hero-logo--fallback">
                {(channel.name || '?').slice(0, 1).toUpperCase()}
              </span>}
          <p className="eyebrow"><Icon d={I.spark} size={14} /> Shared channel</p>
          <h1>
            {channel.channelNumber != null && <span className="epg-num">{channel.channelNumber}</span>}
            {' '}{channel.name}
          </h1>
          <p className="share-hero-meta">
            by {ownerName}
            {shows.length ? ` · ${shows.length} shows` : ''}
            {channel.featured && <span className="featured-badge">Featured</span>}
            {channel.isPublic && <span className="viewonly-badge">Public · View only</span>}
          </p>
          {channel.description && <p className="share-hero-desc">{channel.description}</p>}
          {nowShow && (
            <div className="share-now">
              <span className="epg-tag">NOW PLAYING</span>
              <strong>{nowShow.title}</strong>
              {nowEntry?.startsAt && (
                <span className="epg-time">{fmtTime(nowEntry.startsAt)}–{fmtTime(nowEntry.endsAt)}</span>
              )}
              {nextShow && <span className="share-next">Next: {nextShow.title}</span>}
            </div>
          )}
          <div className="share-hero-cta">
            {added ? (
              <span className="added-pill"><Icon d={I.check} size={16} /> Added to my channels</span>
            ) : (
              <button type="button" className="btn btn-primary btn-lg" disabled={busy} onClick={addToMine}>
                <Icon d={I.plus} size={18} />
                {busy ? 'Adding…' : user ? 'Add to my channels' : 'Login & add channel'}
              </button>
            )}
            <button type="button" className="btn btn-glass btn-lg" onClick={watch}>
              <Icon d={I.play} size={17} /> Watch
            </button>
            <ShareMenu channel={{ ...channel, shareCode: channel.shareCode || code }}
              className="btn btn-glass btn-lg" />
          </div>
          {!user && (
            <p className="muted small share-login-note">
              No account yet? <Link className="inline-link" to={loginNext}>Create one free</Link> —
              you will come straight back here.
            </p>
          )}
        </div>
      </section>

      {notice && <p className="notice banner" role="status">{notice} <Link className="inline-link" to="/guide">Open guide</Link></p>}
      {error && data && <p className="error banner" role="alert">{error.message}</p>}

      <div className="section-head">
        <p className="eyebrow">On this channel</p>
        <h2>Shows preview</h2>
      </div>
      {shows.length === 0 ? (
        <p className="muted">No shows listed yet — add the channel and they will appear in your guide as the owner adds them.</p>
      ) : (
        <div className="share-show-grid stagger">
          {shows.slice(0, 24).map((sh, i) => (
            <article key={sh.id || i} className={`share-show-card ${nowShow?.id === sh.id ? 'on' : ''}`}>
              {posterOf(sh)
                ? <img src={posterOf(sh)} alt="" loading="lazy"
                    onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
                : <span className="share-show-noimg"><Icon d={I.play} size={24} /></span>}
              {nowShow?.id === sh.id && <span className="live-pill share-show-live">ON AIR</span>}
              <strong>{sh.title}</strong>
              <small>
                {sh.scheduleTime ? `Daily ${sh.scheduleTime}` : 'On demand'}
                {sh.durationSec ? ` · ${Math.max(1, Math.round(sh.durationSec / 60))} min` : ''}
              </small>
            </article>
          ))}
        </div>
      )}
    </main>
  );
}
