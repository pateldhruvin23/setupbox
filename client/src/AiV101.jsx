import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api, getSocket } from './api.js';
import { useGlobalSettings } from './globalConfig.js';

/**
 * v10.1 — Telnexa AI round two (built-in, no AI key needed):
 * what-to-watch chat, subtitle translate, channel health, best-time,
 * title fixer, duplicate/broken checker, playlist-to-channel,
 * AI staff scheduler + availability.
 */

const aiOn = (settings, feature) => {
  const ai = settings?.ai || {};
  return ai.enabled !== false && ai[feature] !== false;
};

/* ================= 2. AI what-to-watch chat ================= */
export function WhatToWatchChat({ user, compact = false }) {
  const navigate = useNavigate();
  const settings = useGlobalSettings();
  const [messages, setMessages] = useState([
    { from: 'ai', text: 'Namaste! Tell me what you feel like watching — "something light for family tonight", "bachon ke liye cartoon", "devotional morning".' },
  ]);
  const [input, setInput] = useState('');
  const [context, setContext] = useState({});
  const [suggestions, setSuggestions] = useState([
    'Something light for family tonight', 'Bachon ke liye cartoon', 'Devotional morning',
  ]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const scrollRef = useRef(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, busy]);

  if (!user || !aiOn(settings, 'whatToWatch')) return null;

  const ask = async (raw) => {
    const message = String(raw || input).trim();
    if (!message || busy) return;
    setInput(''); setBusy(true); setNotice('');
    setMessages((m) => [...m, { from: 'me', text: message }]);
    try {
      const d = await api('/api/ai/what-to-watch', {
        method: 'POST', body: { message, context },
      });
      setContext(d.intent || {});
      if (d.suggestions) setSuggestions(d.suggestions);
      setMessages((m) => [...m, { from: 'ai', text: d.reply, picks: d.picks || [] }]);
    } catch (e) {
      setMessages((m) => [...m, { from: 'ai', text: e.message }]);
    } finally { setBusy(false); }
  };

  const watch = (pick, mode) => {
    try {
      localStorage.setItem('stb_phone_tv', JSON.stringify({
        channelId: pick.channel.id, showId: pick.show.id,
        mode, catchUp: mode === 'catchup',
      }));
    } catch { /* ignore */ }
    navigate('/watch');
  };
  const sendToTv = (pick) => {
    let tvId = '';
    try { tvId = localStorage.getItem('stb_remote_tv') || ''; } catch { /* ignore */ }
    if (!tvId) { setNotice('Pair a TV first on the Remote page, then send picks to it.'); return; }
    getSocket().emit('remote:command',
      { tvId, command: { type: 'selectChannel', channelId: pick.channel.id } },
      (ack) => setNotice(ack && !ack.ok ? ack.error : `TV switched to ${pick.channel.name}`));
  };
  const addFromStore = async (pick) => {
    try {
      await api(`/api/store/${pick.channel.id}/add`, { method: 'POST', body: {} });
      setNotice(`${pick.channel.name} added to your line-up.`);
    } catch (e) { setNotice(e.message); }
  };

  return (
    <section className={`panel ai-panel wtw ${compact ? 'wtw--compact' : ''}`} aria-label="AI what to watch">
      <h2>What to watch? <small className="muted">Telnexa AI</small></h2>
      <div className="wtw-log" ref={scrollRef}>
        {messages.map((m, i) => (
          <div key={i} className={`wtw-msg wtw-msg--${m.from}`}>
            <p>{m.text}</p>
            {m.picks?.length > 0 && (
              <div className="wtw-picks">
                {m.picks.map((pick) => (
                  <article key={`${pick.channel.id}-${pick.show.id}`} className="wtw-pick">
                    {pick.show.posterUrl
                      ? <img src={pick.show.posterUrl} alt="" loading="lazy" />
                      : pick.channel.logoUrl && <img src={pick.channel.logoUrl} alt="" loading="lazy" />}
                    <div>
                      <strong>{pick.show.title}</strong>
                      <small>{pick.channel.channelNumber ?? ''} {pick.channel.name}
                        {pick.show.durationSec ? ` · ${Math.round(pick.show.durationSec / 60)} min` : ''}</small>
                      <small>{pick.why}</small>
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                        <button type="button" className="btn btn-primary btn-sm"
                          onClick={() => watch(pick, 'live')}>Watch live</button>
                        <button type="button" className="btn btn-glass btn-sm"
                          onClick={() => watch(pick, 'catchup')}>Catch up</button>
                        <button type="button" className="btn btn-glass btn-sm"
                          onClick={() => sendToTv(pick)}>Send to TV</button>
                        {!pick.inLineup && (
                          <button type="button" className="btn btn-glass btn-sm"
                            onClick={() => addFromStore(pick)}>Add channel</button>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        ))}
        {busy && <p className="muted small">AI is picking…</p>}
      </div>
      {notice && <p className="notice" role="status">{notice}</p>}
      <div className="ai-chips">
        {suggestions.map((s) => (
          <button key={s} type="button" className="ai-chip" onClick={() => ask(s)}>{s}</button>
        ))}
      </div>
      <form className="ai-search" onSubmit={(e) => { e.preventDefault(); ask(); }}>
        <input value={input} onChange={(e) => setInput(e.target.value)}
          placeholder="Ask — funny Gujarati comedy, shorter, not news…"
          aria-label="Ask AI what to watch" />
        <button className="btn btn-primary" disabled={busy || !input.trim()}>Ask AI</button>
      </form>
    </section>
  );
}

export function WhatToWatchFab({ user }) {
  const settings = useGlobalSettings();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  if (!user || !aiOn(settings, 'whatToWatch')) return null;
  if (['/admin', '/tv', '/watch', '/login', '/remote'].some((p) => pathname.startsWith(p))) return null;
  return (
    <>
      <button type="button" className="wtw-fab" aria-label="AI what to watch"
        aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        AI picks
      </button>
      {open && (
        <div className="wtw-pop" role="dialog" aria-label="AI what to watch chat">
          <button type="button" className="wtw-close" aria-label="Close"
            onClick={() => setOpen(false)}>×</button>
          <WhatToWatchChat user={user} compact />
        </div>
      )}
    </>
  );
}

/* ================= 5. Subtitles ================= */
export const SUBTITLE_LANGS = [
  { code: 'off', label: 'Off' }, { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi' }, { code: 'gu', label: 'Gujarati' },
];
const SUB_KEY = 'stb_subtitle_lang';
export function getSubtitleLang(user) {
  if (user?.subtitleLang) return user.subtitleLang;
  try { return localStorage.getItem(SUB_KEY) || 'off'; } catch { return 'off'; }
}
export function useSubtitleLang(user) {
  const [lang, setLangState] = useState(() => getSubtitleLang(user));
  useEffect(() => { if (user?.subtitleLang) setLangState(user.subtitleLang); }, [user?.subtitleLang]);
  useEffect(() => {
    const on = (e) => setLangState(e.detail);
    window.addEventListener('stb-subtitle-lang', on);
    return () => window.removeEventListener('stb-subtitle-lang', on);
  }, []);
  const setLang = useCallback((next) => {
    setLangState(next);
    try { localStorage.setItem(SUB_KEY, next); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('stb-subtitle-lang', { detail: next }));
    api('/api/me/subtitle-lang', { method: 'PATCH', body: { subtitleLang: next } })
      .catch(() => { /* device pref already saved */ });
  }, []);
  return [lang, setLang];
}

export function SubtitleLangPicker({ user, className = '' }) {
  const settings = useGlobalSettings();
  const [lang, setLang] = useSubtitleLang(user);
  if (!aiOn(settings, 'subtitles')) return null;
  return (
    <label className={`subtitle-picker ${className}`}>
      <span>Subtitles</span>
      <select value={lang} aria-label="Subtitle language"
        onChange={(e) => setLang(e.target.value)}>
        {SUBTITLE_LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
      </select>
    </label>
  );
}

/** Translated overlay captions for custom sources / subtitle files. */
export function SubtitleOverlay({ show, posSec, lang }) {
  const [cues, setCues] = useState([]);
  const [note, setNote] = useState('');
  useEffect(() => {
    let cancelled = false;
    setCues([]); setNote('');
    if (!show?.id || !lang || lang === 'off') return undefined;
    api(`/api/shows/${show.id}/subtitles?lang=${lang}`)
      .then((d) => {
        if (cancelled) return;
        setCues(d.cues || []);
        if (d.note && !(d.cues || []).length) setNote(d.note);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [show?.id, lang]);
  if (!lang || lang === 'off') return null;
  const cue = cues.find((c) => posSec >= c.start && posSec < c.end);
  if (!cue && !note) return null;
  return (
    <div className="subtitle-overlay" aria-live="polite">
      {cue ? cue.text : <small>{note}</small>}
    </div>
  );
}

/** Ask YouTube to show its caption track in the chosen language.
 *  YouTube controls availability — best-effort via the player API. */
export function applyYouTubeSubtitleLang(player, lang) {
  if (!player) return;
  try {
    if (!lang || lang === 'off') {
      player.unloadModule?.('captions');
      player.unloadModule?.('cc');
      player.setOption?.('captions', 'track', {});
      player.setOption?.('cc', 'track', {});
      return;
    }
    player.loadModule?.('captions');
    player.loadModule?.('cc');
    const track = { languageCode: lang };
    player.setOption?.('captions', 'track', track);
    player.setOption?.('cc', 'track', track);
  } catch { /* YouTube module API is best-effort */ }
}

/* ================= Studio AI tools (9,10,11,12 + subtitles) ================= */
function useAiAction() {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const run = async (key, fn) => {
    setBusy(key); setError(''); setNotice('');
    try { const out = await fn(); if (out?.message) setNotice(out.message); return out; }
    catch (e) { setError(e.message); return null; } finally { setBusy(''); }
  };
  return { busy, error, notice, run, setError, setNotice };
}

export function StudioAi101({ channel, shows = [], onChanged }) {
  const settings = useGlobalSettings();
  const [tab, setTab] = useState('health');
  const [health, setHealth] = useState(null);
  const [best, setBest] = useState(null);
  const [fixes, setFixes] = useState(null);
  const [pickedFixes, setPickedFixes] = useState(new Set());
  const [report, setReport] = useState(null);
  const { busy, error, notice, run } = useAiAction();
  const channelId = channel?.id;

  const loadHealth = useCallback(() => {
    if (!channelId) return;
    api(`/api/channels/${channelId}/ai-health`)
      .then((d) => setHealth(d.health)).catch(() => {});
  }, [channelId]);
  useEffect(() => { setHealth(null); setBest(null); setFixes(null); setReport(null); loadHealth(); }, [loadHealth]);

  if (!channel) return null;
  const tabs = [
    ['health', 'Health score', 'channelHealth'], ['best', 'Best time', 'bestTime'],
    ['titles', 'Title fixer', 'titleFixer'], ['check', 'Link checker', 'linkChecker'],
    ['subs', 'Subtitles', 'subtitles'],
  ].filter(([, , feature]) => aiOn(settings, feature));
  if (!tabs.length) return null;
  const activeTab = tabs.some(([id]) => id === tab) ? tab : tabs[0][0];

  return (
    <section className="panel ai-panel" aria-label="AI channel tools">
      <h3>Telnexa AI tools <small className="muted">(built-in)</small></h3>
      <div className="ai-chips" role="tablist" aria-label="AI tools">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={activeTab === id}
            className={`ai-chip ${activeTab === id ? 'on' : ''}`}
            onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}

      {activeTab === 'health' && (
        <div>
          {!health && <p className="muted small">Scoring channel…</p>}
          {health && (
            <>
              <div className="health-head">
                <div className={`health-score health-score--${health.score >= 65 ? 'good' : health.score >= 45 ? 'mid' : 'bad'}`}>
                  {health.score}<small>/100</small>
                </div>
                <div>
                  <strong>{health.grade}</strong>
                  <p className="muted small" style={{ margin: '4px 0' }}>{health.summary}</p>
                </div>
              </div>
              <ul className="health-checks">
                {health.checks.map((c) => (
                  <li key={c.key}>
                    <span>{c.ok ? '✓' : '○'} {c.label} <small className="muted">{c.points}/{c.max}</small></span>
                    {!c.ok && c.fix && !['ai-autofill', 'link-check'].includes(c.fix) && (
                      <button type="button" className="btn btn-glass btn-sm" disabled={!!busy}
                        onClick={() => run(`fix-${c.fix}`, async () => {
                          const d = await api(`/api/channels/${channelId}/ai-health/fix`, {
                            method: 'POST', body: { fix: c.fix },
                          });
                          setHealth(d.health); onChanged?.();
                          return d;
                        })}>Fix</button>
                    )}
                    {!c.ok && c.fix === 'ai-autofill' && <small className="muted">Use AI Auto-fill above</small>}
                    {!c.ok && c.fix === 'link-check' && (
                      <button type="button" className="btn btn-glass btn-sm"
                        onClick={() => setTab('check')}>Check</button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {activeTab === 'best' && (
        <div>
          <p className="muted small">
            Learns peak viewing hours from watch analytics (typical category
            times until enough data), then pins shows there.
          </p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-glass" disabled={!!busy}
              onClick={() => run('best', async () => {
                const d = await api(`/api/channels/${channelId}/ai-best-time`);
                setBest(d); return d;
              })}>{busy === 'best' ? 'Learning…' : 'Show best times'}</button>
            {best && (
              <button type="button" className="btn btn-primary" disabled={!!busy}
                onClick={() => run('best-apply', async () => {
                  const d = await api(`/api/channels/${channelId}/ai-best-time/apply`, { method: 'POST', body: {} });
                  setBest(d); onChanged?.(); return d;
                })}>Apply pins</button>
            )}
          </div>
          {best && (
            <>
              <p className="muted small">{best.note}{best.learning ? ' (learning)' : ''}</p>
              <div className="hour-chart" aria-label="Viewing by hour">
                {best.chart.map((r) => {
                  const max = Math.max(1, ...best.chart.map((x) => x.score));
                  return (
                    <div key={r.hour} className="hour-bar" title={`${r.hour}:00 — ${r.plays} plays`}>
                      <i style={{ height: `${Math.max(4, (r.score / max) * 64)}px` }}
                        className={best.peakHours.includes(r.hour) ? 'peak' : ''} />
                      <small>{r.hour % 3 === 0 ? r.hour : ''}</small>
                    </div>
                  );
                })}
              </div>
              <ul className="ai-history">
                {best.suggestions.map((s) => (
                  <li key={s.time}><strong>{s.time}</strong> {s.label}
                    {s.showTitle ? ` — ${s.showTitle}` : ''}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {activeTab === 'titles' && (
        <div>
          <p className="muted small">
            Cleans clickbait caps, emoji/hashtag spam and adds episode
            numbers to series. Preview first — undo available after applying.
          </p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-glass" disabled={!!busy}
              onClick={() => run('titles', async () => {
                const d = await api(`/api/channels/${channelId}/ai-title-fixes`);
                setFixes(d);
                setPickedFixes(new Set((d.fixes || []).map((f) => f.showId)));
                return { message: d.fixes.length ? `${d.fixes.length} title(s) can be cleaned.` : 'Titles already look clean.' };
              })}>{busy === 'titles' ? 'Checking…' : 'Preview title fixes'}</button>
            {fixes?.fixes?.length > 0 && (
              <button type="button" className="btn btn-primary" disabled={!!busy || !pickedFixes.size}
                onClick={() => run('titles-apply', async () => {
                  const d = await api(`/api/channels/${channelId}/ai-title-fixes/apply`, {
                    method: 'POST', body: { showIds: [...pickedFixes] },
                  });
                  setFixes(null); onChanged?.(); return d;
                })}>Apply {pickedFixes.size} fix(es)</button>
            )}
            {fixes?.lastBatchId && (
              <button type="button" className="btn btn-glass" disabled={!!busy}
                onClick={() => run('titles-undo', async () => {
                  const d = await api(`/api/channels/${channelId}/ai-title-fixes/undo`, {
                    method: 'POST', body: { batchId: fixes.lastBatchId },
                  });
                  setFixes(null); onChanged?.(); return d;
                })}>Undo last batch</button>
            )}
          </div>
          {fixes?.fixes?.length > 0 && (
            <div className="ai-show-list">
              {fixes.fixes.map((f) => (
                <label key={f.showId} className="ai-show">
                  <input type="checkbox" checked={pickedFixes.has(f.showId)}
                    onChange={(e) => {
                      const next = new Set(pickedFixes);
                      if (e.target.checked) next.add(f.showId); else next.delete(f.showId);
                      setPickedFixes(next);
                    }} />
                  <span><s>{f.from}</s><small>→ {f.to}</small></span>
                </label>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'check' && (
        <div>
          <p className="muted small">
            Finds duplicates, private/deleted YouTube videos, dead custom
            links and wrong durations. Also runs weekly automatically —
            you are notified only if issues are found.
          </p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" disabled={!!busy}
              onClick={() => run('check', async () => {
                const d = await api(`/api/channels/${channelId}/ai-link-check`, { method: 'POST', body: {} });
                setReport(d.report);
                const s = d.report.summary;
                return { message: `Checked ${s.totalShows} shows: ${s.duplicates} duplicates, ${s.broken} broken, ${s.durations} wrong durations.` };
              })}>{busy === 'check' ? 'Checking…' : 'Run checker'}</button>
            {report?.issues?.length > 0 && (
              <>
                <button type="button" className="btn btn-glass" disabled={!!busy}
                  onClick={() => run('check-fix', async () => {
                    const d = await api(`/api/channels/${channelId}/ai-link-check/fix`, {
                      method: 'POST', body: { action: 'all' },
                    });
                    onChanged?.(); loadHealth(); return d;
                  })}>Fix all (remove + repair)</button>
              </>
            )}
          </div>
          {report && (
            report.issues.length ? (
              <ul className="ai-history">
                {report.issues.map((issue, i) => (
                  <li key={`${issue.showId}-${i}`}>
                    <strong>{issue.kind}</strong> — {issue.title}
                    <small className="muted"> · {issue.detail}</small>
                  </li>
                ))}
              </ul>
            ) : <p className="muted small">All clear — no duplicates or broken shows.</p>
          )}
        </div>
      )}

      {activeTab === 'subs' && (
        <SubtitleShowEditor channelId={channelId} shows={shows} onChanged={onChanged} />
      )}
    </section>
  );
}

function SubtitleShowEditor({ channelId, shows, onChanged }) {
  const [showId, setShowId] = useState('');
  const [url, setUrl] = useState('');
  const [lang, setLang] = useState('en');
  const { busy, error, notice, run } = useAiAction();
  const show = shows.find((s) => s.id === showId) || shows[0];
  useEffect(() => {
    if (show) { setShowId(show.id); setLang(show.subtitleLang || 'en'); setUrl(''); }
  }, [show?.id]); // eslint-disable-line
  if (!shows.length) return <p className="muted small">Add shows first, then attach subtitles.</p>;
  const save = (subtitleUrl) => run('subs', async () => {
    const d = await api(`/api/channels/${channelId}/shows/${show.id}/subtitle`, {
      method: 'PATCH', body: { subtitleUrl, subtitleLang: lang },
    });
    onChanged?.();
    return { message: subtitleUrl ? 'Subtitles saved — viewers can translate them to English/Hindi/Gujarati.' : 'Subtitles removed.', ...d };
  });
  const onFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 1000000) { run('subs', async () => { throw new Error('Subtitle file too large (max 1MB)'); }); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      save(`data:text/vtt;base64,${btoa(unescape(encodeURIComponent(text)))}`);
    };
    reader.readAsText(file);
  };
  return (
    <div>
      <p className="muted small">
        Add a .vtt/.srt file or link per show. Viewers pick English/Hindi/
        Gujarati and Telnexa translates the overlay. For YouTube shows,
        YouTube's own caption track is used where available.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
      <div className="ai-grid">
        <label>Show
          <select value={show?.id || ''} onChange={(e) => setShowId(e.target.value)}>
            {shows.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}{s.subtitleUrl ? ' (has subtitles)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label>Subtitle file language
          <select value={lang} onChange={(e) => setLang(e.target.value)}>
            {SUBTITLE_LANGS.filter((l) => l.code !== 'off')
              .map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
          </select>
        </label>
        <label>Upload .vtt / .srt
          <input type="file" accept=".vtt,.srt,text/vtt" onChange={onFile} />
        </label>
        <label>Or subtitle link
          <input value={url} onChange={(e) => setUrl(e.target.value)}
            placeholder="https://…/subtitles.vtt" />
        </label>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" disabled={!!busy || !url.trim()}
          onClick={() => save(url.trim())}>Save link</button>
        {show?.subtitleUrl && (
          <button type="button" className="btn btn-glass" disabled={!!busy}
            onClick={() => save('')}>Remove subtitles</button>
        )}
      </div>
    </div>
  );
}

/* ================= 13. Playlist-to-channel ================= */
export function PlaylistToChannels({ onCreated }) {
  const settings = useGlobalSettings();
  const [input, setInput] = useState('');
  const [proposals, setProposals] = useState(null);
  const [picked, setPicked] = useState(new Set());
  const [names, setNames] = useState({});
  const { busy, error, notice, run } = useAiAction();
  if (!aiOn(settings, 'playlistChannels')) return null;
  return (
    <section className="panel ai-panel" aria-label="AI playlist to channel">
      <h3>AI: playlist → channels</h3>
      <p className="muted small">
        Paste a YouTube playlist link, a channel @handle, or a list of video
        links. AI groups them into themed channels — create the ones you like.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
      <textarea value={input} onChange={(e) => setInput(e.target.value)} rows={3}
        placeholder={'https://youtube.com/playlist?list=…  or  @channel  or  video links, one per line'}
        aria-label="Playlist, channel or video links" style={{ width: '100%' }} />
      <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" disabled={!!busy || !input.trim()}
          onClick={() => run('preview', async () => {
            const d = await api('/api/ai/playlist-channels/preview', {
              method: 'POST', body: { input },
            });
            setProposals(d.proposals);
            setPicked(new Set(d.proposals.map((_, i) => i)));
            setNames(Object.fromEntries(d.proposals.map((p, i) => [i, p.name])));
            return { message: `${d.totalVideos} videos grouped into ${d.proposals.length} channel proposal(s).` };
          })}>{busy === 'preview' ? 'Grouping…' : 'Group with AI'}</button>
        {proposals?.length > 0 && (
          <button type="button" className="btn btn-primary" disabled={!!busy || !picked.size}
            onClick={() => run('create', async () => {
              const chosen = proposals
                .map((p, i) => ({ ...p, name: names[i] || p.name }))
                .filter((_, i) => picked.has(i));
              const d = await api('/api/ai/playlist-channels/create', {
                method: 'POST', body: { proposals: chosen },
              });
              setProposals(null); onCreated?.(d.created);
              return d;
            })}>Create {picked.size} channel(s)</button>
        )}
      </div>
      {proposals?.map((p, i) => (
        <div key={i} className="ai-preview">
          <label className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <input type="checkbox" checked={picked.has(i)}
              onChange={(e) => {
                const next = new Set(picked);
                if (e.target.checked) next.add(i); else next.delete(i);
                setPicked(next);
              }} />
            <img className="ai-logo" src={p.logoUrl} alt="" />
            <input value={names[i] || p.name} aria-label="Channel name"
              onChange={(e) => setNames({ ...names, [i]: e.target.value })} />
            <small className="muted">{p.category} · {p.videos.length} shows</small>
          </label>
          <p className="muted small">{p.videos.slice(0, 5).map((v) => v.title).join(' · ')}
            {p.videos.length > 5 ? ` · +${p.videos.length - 5} more` : ''}</p>
        </div>
      ))}
    </section>
  );
}

/* ================= Admin: health list + AI scheduler ================= */
export function AdminChannelHealth({ setError }) {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    api('/api/admin/ai/channel-health')
      .then((d) => setRows(d.channels || []))
      .catch((e) => setError?.(e));
  }, []); // eslint-disable-line
  if (!rows) return <div className="adm-skel" />;
  return (
    <section className="adm-card">
      <h3>AI channel health — worst first</h3>
      <p className="adm-muted adm-small">
        Score covers logo, description, show count, duplicates, broken
        shows, schedule gaps, freshness, category/tags and logo overlay.
        Uploaders fix from Studio → AI tools.
      </p>
      <div className="adm-table-wrap">
        <table className="adm-table">
          <thead><tr><th>Score</th><th>Channel</th><th>Owner</th><th>Shows</th><th>Issues</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.channelId}>
                <td><strong>{r.score}</strong> <small className="adm-muted">{r.grade}</small></td>
                <td>{r.name}</td>
                <td>{r.ownerEmail || '—'}</td>
                <td>{r.showCount}</td>
                <td>{r.checks.filter((c) => !c.ok).map((c) => c.label).join(', ') || 'None'}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={5}>No channels yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_NAMES = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };

export function AvailabilityEditor({ setError, setNotice }) {
  const [availability, setAvailability] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api('/api/admin/v101/availability')
      .then((d) => setAvailability(d.availability))
      .catch((e) => setError?.(e));
  }, []); // eslint-disable-line
  if (!availability) return <div className="adm-skel" />;
  const setDay = (day, patch) => setAvailability({
    ...availability, [day]: { ...availability[day], ...patch },
  });
  const save = async () => {
    setBusy(true);
    try {
      const d = await api('/api/admin/v101/availability', {
        method: 'PATCH', body: { availability },
      });
      setNotice?.(d.message);
    } catch (e) { setError?.(e); } finally { setBusy(false); }
  };
  return (
    <section className="adm-card">
      <h3>My availability</h3>
      <p className="adm-muted adm-small">
        The AI staff scheduler uses this, plus approved leave and holidays.
        Days left on use the shift times below.
      </p>
      <div className="adm-table-wrap">
        <table className="adm-table">
          <thead><tr><th>Day</th><th>Available</th><th>From</th><th>To</th></tr></thead>
          <tbody>
            {DAY_KEYS.map((day) => (
              <tr key={day}>
                <td>{DAY_NAMES[day]}</td>
                <td>
                  <input type="checkbox" checked={availability[day].available}
                    aria-label={`${DAY_NAMES[day]} available`}
                    onChange={(e) => setDay(day, { available: e.target.checked })} />
                </td>
                <td><input type="time" value={availability[day].start}
                  aria-label={`${DAY_NAMES[day]} start`}
                  onChange={(e) => setDay(day, { start: e.target.value })} /></td>
                <td><input type="time" value={availability[day].end}
                  aria-label={`${DAY_NAMES[day]} end`}
                  onChange={(e) => setDay(day, { end: e.target.value })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button type="button" className="adm-btn adm-btn--primary" disabled={busy} onClick={save}>
        {busy ? 'Saving…' : 'Save availability'}
      </button>
    </section>
  );
}

export function AiSchedulerAdmin({ setError, setNotice }) {
  const [weekStart, setWeekStart] = useState('');
  const [minStaff, setMinStaff] = useState(2);
  const [maxHours, setMaxHours] = useState(40);
  const [plan, setPlan] = useState(null);
  const [busy, setBusy] = useState('');
  const run = async (key, fn) => {
    setBusy(key);
    try { const d = await fn(); if (d?.message) setNotice?.(d.message); return d; }
    catch (e) { setError?.(e); return null; } finally { setBusy(''); }
  };
  const removeShift = (idx) => setPlan({
    ...plan, shifts: plan.shifts.filter((_, i) => i !== idx),
  });
  return (
    <section className="adm-card">
      <h3>AI staff scheduler</h3>
      <p className="adm-muted adm-small">
        Builds the weekly rota from availability, approved leave, holidays,
        min-staff, max hours and fairness (hours + weekends balanced),
        with extra cover on busy viewing days. Preview, edit, then publish —
        employee publishes need super-admin approval.
      </p>
      <div className="adm-form-grid">
        <label>Week starting (Monday)
          <input type="date" value={weekStart} onChange={(e) => setWeekStart(e.target.value)} />
        </label>
        <label>Min staff per day
          <input type="number" min="0" max="50" value={minStaff}
            onChange={(e) => setMinStaff(Number(e.target.value))} />
        </label>
        <label>Max hours / week
          <input type="number" min="4" max="80" value={maxHours}
            onChange={(e) => setMaxHours(Number(e.target.value))} />
        </label>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        <button type="button" className="adm-btn adm-btn--primary" disabled={!!busy}
          onClick={() => run('preview', async () => {
            const d = await api('/api/admin/v101/ai-rota/preview', {
              method: 'POST',
              body: { weekStart: weekStart || undefined, minStaff, maxHoursPerWeek: maxHours },
            });
            setPlan(d); setWeekStart(d.weekStart);
            return { message: `Preview: ${d.shifts.length} shifts for week of ${d.weekStart}.` };
          })}>{busy === 'preview' ? 'Scheduling…' : 'Generate rota with AI'}</button>
        {plan?.shifts?.length > 0 && (
          <button type="button" className="adm-btn adm-btn--primary" disabled={!!busy}
            onClick={() => run('publish', async () => {
              const d = await api('/api/admin/v101/ai-rota/publish', {
                method: 'POST',
                body: { weekStart: plan.weekStart, shifts: plan.shifts, replace: true },
              });
              if (d.approvalRequired) return { message: d.message };
              setPlan(null);
              return d;
            })}>{busy === 'publish' ? 'Publishing…' : `Publish ${plan.shifts.length} shifts`}</button>
        )}
      </div>
      {plan && (
        <>
          {plan.warnings?.map((w) => (
            <p key={w.date} className="adm-banner adm-banner--error" role="alert">{w.message}</p>
          ))}
          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead><tr><th>Date</th><th>Employee</th><th>Shift</th><th>Hours</th><th /></tr></thead>
              <tbody>
                {plan.shifts.map((s, i) => (
                  <tr key={`${s.date}-${s.userId}-${i}`}>
                    <td>{s.date}</td><td>{s.userName}</td>
                    <td>{s.start}–{s.end}</td><td>{s.hours}</td>
                    <td>
                      <button type="button" className="adm-btn"
                        aria-label={`Remove ${s.userName} on ${s.date}`}
                        onClick={() => removeShift(i)}>Remove</button>
                    </td>
                  </tr>
                ))}
                {!plan.shifts.length && <tr><td colSpan={5}>No shifts could be scheduled — check availability/leave.</td></tr>}
              </tbody>
            </table>
          </div>
          <h4>Fairness summary</h4>
          <ul className="ai-history">
            {plan.summary.map((s) => (
              <li key={s.userId}>{s.userName}: {s.hours}h · {s.shifts} shift(s) · {s.weekendShifts} weekend</li>
            ))}
          </ul>
          {plan.conflicts?.length > 0 && (
            <p className="adm-muted adm-small">
              Skipped (on leave): {[...new Set(plan.conflicts.map((c) => `${c.userName} ${c.date}`))].join(', ')}
            </p>
          )}
        </>
      )}
    </section>
  );
}
