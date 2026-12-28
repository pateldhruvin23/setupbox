import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from './api.js';
import { loadPrefs } from './mobilePrefs.js';
import { useGlobalSettings } from './globalConfig.js';

/**
 * v10 — SetupBox AI (built-in smart engine; no AI key needed),
 * uploader opt-in, per-channel notification bell.
 */

const IDEA_CHIPS = [
  'Gujarati bhajan morning', 'Kids cartoon Hindi', 'Funny Gujarati comedy evening',
  'Old Hindi songs', 'Cricket highlights', 'Vegetarian recipes',
  'Morning yoga and meditation', 'Punjabi music party',
];

export function BecomeUploader({ user, setUser }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  if (!user) return null;
  if (user.isUploader || user.uploaderStatus === 'approved') {
    return (
      <section className="panel ai-panel" aria-label="Uploader">
        <h2>Uploader <span className="verified-badge">Active</span></h2>
        <p className="muted small">Studio is open for you — create channels, add shows, or let SetupBox AI build a channel for you.</p>
        <Link className="btn btn-primary btn-sm" to="/studio">Open Studio</Link>
      </section>
    );
  }
  const pending = user.uploaderStatus === 'pending';
  const become = async () => {
    setBusy(true); setError(''); setMsg('');
    try {
      const d = await api('/api/uploader/become', { method: 'POST', body: {} });
      if (d.user && setUser) setUser(d.user);
      setMsg(d.message || 'Done.');
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  return (
    <section className="panel ai-panel" aria-label="Become an uploader">
      <h2>Become an uploader</h2>
      <p className="muted small">
        Watching is for everyone. Studio — creating channels and adding shows —
        is for uploaders. Opt in and Studio appears in your menu.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {msg && <p className="notice" role="status">{msg}</p>}
      <button type="button" className="btn btn-primary" disabled={busy || pending} onClick={become}>
        {pending ? 'Request pending admin approval' : busy ? 'One moment…' : 'Become an uploader'}
      </button>
    </section>
  );
}

function ShowPickList({ shows, picked, setPicked }) {
  if (!shows.length) return <p className="muted small">No shows found yet.</p>;
  return (
    <div className="ai-show-list">
      {shows.map((s) => {
        const id = s.videoId || s.youtube_video_id;
        const on = picked.has(id);
        return (
          <label key={id} className={`ai-show ${on ? 'on' : ''}`}>
            <input type="checkbox" checked={on} onChange={(e) => {
              const next = new Set(picked);
              if (e.target.checked) next.add(id); else next.delete(id);
              setPicked(next);
            }} />
            {s.thumbnail && <img src={s.thumbnail} alt="" loading="lazy" />}
            <span>{s.title}
              <small>{s.channelTitle || s.channel_title || ''}
                {s.durationSec ? ` · ${Math.round(s.durationSec / 60)} min` : ''}
                {s.viewCount ? ` · ${s.viewCount >= 1e6 ? `${(s.viewCount / 1e6).toFixed(1)}M` : `${Math.round(s.viewCount / 1000)}K`} views` : ''}
                {s.episodeNumber ? ` · Ep ${s.episodeNumber}` : ''}</small>
              {s.aiScore != null && <small className="ai-score">AI score {s.aiScore}/100
                {s.scoreReasons?.length ? ` — ${s.scoreReasons.join(' · ')}` : ''}</small>}
            </span>
          </label>
        );
      })}
    </div>
  );
}

export function AiChannelGenerator({ onCreated }) {
  const [idea, setIdea] = useState('');
  const [language, setLanguage] = useState('auto');
  const [audience, setAudience] = useState('everyone');
  const [mood, setMood] = useState('auto');
  const [count, setCount] = useState(24);
  const [frequency, setFrequency] = useState('weekly');
  const [plan, setPlan] = useState(null);
  const [shows, setShows] = useState([]);
  const [picked, setPicked] = useState(new Set());
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [warning, setWarning] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [roll, setRoll] = useState(0);
  const [logoStyleId, setLogoStyleId] = useState('');
  const [premiumOn, setPremiumOn] = useState(false);
  const [freePreview, setFreePreview] = useState(3);
  const [refreshMode, setRefreshMode] = useState('approve');
  const [engineLabel, setEngineLabel] = useState('SetupBox AI (built-in)');

  const preview = async (nextRoll = 0) => {
    setBusy('preview'); setError(''); setNotice('');
    try {
      const d = await api('/api/ai/channel/preview', {
        method: 'POST',
        body: { idea, language, audience, mood, count, roll: nextRoll },
      });
      setPlan(d.plan); setShows(d.shows || []);
      setPicked(new Set((d.shows || []).map((s) => s.videoId || s.youtube_video_id)));
      setName(d.plan?.name || ''); setDescription(d.plan?.description || '');
      setLogoStyleId(d.plan?.logoStyles?.[0]?.id || '');
      setPremiumOn(!!d.plan?.premium?.recommended);
      setFreePreview(d.plan?.premium?.freePreviewShows ?? 3);
      setEngineLabel(d.engineLabel || 'SetupBox AI (built-in)');
      setWarning(d.warning || '');
    } catch (e) {
      setError(e.status === 404
        ? 'Smart AI is updating on the server — create a new Lightsail deployment for the backend, then try again.'
        : e.message);
    } finally { setBusy(''); }
  };

  const create = async () => {
    setBusy('create'); setError('');
    try {
      const chosen = shows.filter((s) => picked.has(s.videoId || s.youtube_video_id));
      const d = await api('/api/ai/channel/create', {
        method: 'POST',
        body: {
          idea, plan, name, description, shows: chosen, frequency, count: 10,
          logoStyleId, premiumOnly: premiumOn, freePreviewShows: Number(freePreview),
          premium: plan?.premium, refreshEnabled: frequency !== 'none', refreshMode,
        },
      });
      setNotice(d.message || 'Channel created.');
      setPlan(null); setShows([]);
      onCreated?.(d.channel);
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  };

  return (
    <section className="panel ai-panel" aria-label="AI channel generator">
      <div className="section-head">
        <p className="eyebrow">{engineLabel} · Smart AI v10.5</p>
        <h2>AI: create a whole channel</h2>
      </div>
      <p className="muted small">
        Type an idea in English or Hinglish — AI brain plans audience, language mix
        and dayparts, scores shows, orders series, designs logo/banner and suggests
        Premium. Preview first, edit, then create.
      </p>
      <div className="ai-chips">
        {IDEA_CHIPS.map((c) => (
          <button key={c} type="button" className="ai-chip" onClick={() => setIdea(c)}>{c}</button>
        ))}
      </div>
      <form className="form" onSubmit={(e) => { e.preventDefault(); setRoll(0); preview(0); }}>
        <label>Channel idea
          <input value={idea} onChange={(e) => setIdea(e.target.value)}
            placeholder="e.g. Gujarati bhajan morning" required />
        </label>
        <div className="ai-grid">
          <label>Language
            <select value={language} onChange={(e) => setLanguage(e.target.value)}>
              <option value="auto">Auto-detect</option>
              {['gujarati', 'hindi', 'punjabi', 'marathi', 'tamil', 'telugu', 'bengali', 'english']
                .map((l) => <option key={l} value={l}>{l[0].toUpperCase() + l.slice(1)}</option>)}
            </select>
          </label>
          <label>Audience
            <select value={audience} onChange={(e) => setAudience(e.target.value)}>
              <option value="everyone">Everyone</option>
              <option value="family">Family</option>
              <option value="kids">Kids</option>
              <option value="seniors">Seniors</option>
            </select>
          </label>
          <label>Mood
            <select value={mood} onChange={(e) => setMood(e.target.value)}>
              <option value="auto">Auto</option>
              <option value="morning">Morning</option>
              <option value="evening">Evening</option>
              <option value="night">Calm / night</option>
              <option value="party">Party</option>
            </select>
          </label>
          <label>Shows to find
            <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
              {[12, 24, 36, 50].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        </div>
        <button className="btn btn-primary" disabled={busy === 'preview' || !idea.trim()}>
          {busy === 'preview' ? 'AI is searching…' : 'Generate preview'}
        </button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
      {warning && <p className="notice" role="status">{warning}</p>}
      {plan && (
        <div className="ai-preview">
          <div className="ai-plan-head">
            {plan.logoUrl && <img className="ai-logo" src={plan.logoUrl} alt="" />}
            <div>
              <strong>{name}</strong>
              <small>{plan.category} · 24/7 auto programming · logo on video
                {plan.tags?.length ? ` · ${plan.tags.join(', ')}` : ''}</small>
            </div>
          </div>
          <label>Channel name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label>Description
            <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
          {plan.tagline && <p className="muted small">Tagline: <strong>{plan.tagline}</strong>
            {plan.languageMix ? ` · Language: ${Object.entries(plan.languageMix).map(([k, v]) => `${k} ${v}%`).join(', ')}` : ''}</p>}
          {plan.nameOptions?.length > 1 && (
            <div className="ai-chips" aria-label="Name options">
              {plan.nameOptions.map((n) => (
                <button key={n} type="button" className={`ai-chip ${name === n ? 'on' : ''}`}
                  onClick={() => setName(n)}>{n}</button>
              ))}
            </div>
          )}
          {plan.dayparts?.length > 0 && (
            <p className="muted small">Dayparts: {plan.dayparts.map((d) => d.label || d.key).join(' → ')}</p>
          )}
          {plan.logoStyles?.length > 0 && (
            <>
              <p className="muted small">Logo + banner style (tap to pick, download from preview):</p>
              <div className="ai-logo-styles">
                {plan.logoStyles.map((st) => (
                  <button key={st.id} type="button"
                    className={`ai-logo-style ${logoStyleId === st.id ? 'on' : ''}`}
                    onClick={() => setLogoStyleId(st.id)} aria-pressed={logoStyleId === st.id}>
                    <img src={st.logoUrl} alt="" /><small>{st.label}</small>
                  </button>
                ))}
              </div>
              {plan.logoStyles.find((x) => x.id === logoStyleId)?.bannerUrl && (
                <img className="ai-banner" alt="Channel banner preview"
                  src={plan.logoStyles.find((x) => x.id === logoStyleId).bannerUrl} />
              )}
              <div className="row">
                <a className="btn btn-glass btn-sm" download="setupbox-logo.svg"
                  href={plan.logoStyles.find((x) => x.id === logoStyleId)?.logoUrl}>Download logo</a>
                <a className="btn btn-glass btn-sm" download="setupbox-banner.svg"
                  href={plan.logoStyles.find((x) => x.id === logoStyleId)?.bannerUrl}>Download banner</a>
              </div>
            </>
          )}
          {plan.premium && (
            <div className="ai-premium-box">
              <strong>AI Premium suggestion: {plan.premium.recommended ? 'Make it Premium' : 'Keep it free'}</strong>
              <p className="muted small">{plan.premium.reason}
                {plan.premium.priceLabel ? ` Suggested ${plan.premium.priceLabel} / ${plan.premium.planDays} days.` : ''}</p>
              <label className="pref-row"><span>Premium-only channel</span>
                <span className="switch"><input type="checkbox" checked={premiumOn}
                  onChange={(e) => setPremiumOn(e.target.checked)} /><i /></span></label>
              {premiumOn && (
                <label>Free preview shows
                  <input type="number" min="0" max="20" value={freePreview}
                    onChange={(e) => setFreePreview(e.target.value)} />
                </label>
              )}
            </div>
          )}
          <p className="muted small">{picked.size} of {shows.length} shows selected (AI-scored, series in order). Untick any you don't want.</p>
          <ShowPickList shows={shows} picked={picked} setPicked={setPicked} />
          <label>Keep it fresh automatically
            <select value={frequency} onChange={(e) => setFrequency(e.target.value)}>
              <option value="none">No — one-time only</option>
              <option value="daily">AI top-up daily</option>
              <option value="weekly">AI top-up weekly</option>
            </select>
          </label>
          <label>Weekly AI auto-refresh
            <select value={refreshMode} onChange={(e) => setRefreshMode(e.target.value)}>
              <option value="approve">Suggest weekly — I approve</option>
              <option value="auto">Full-auto weekly refresh</option>
            </select>
          </label>
          <div className="row">
            <button type="button" className="btn btn-primary" disabled={busy === 'create'} onClick={create}>
              {busy === 'create' ? 'Creating…' : `Create channel (${picked.size} shows)`}
            </button>
            <button type="button" className="btn btn-glass" disabled={busy === 'preview'}
              onClick={() => { const r = roll + 5; setRoll(r); preview(r); }}>
              Re-roll shows
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export function AiAutoFillPanel({ channel, onChanged }) {
  const [rule, setRule] = useState(null);
  const [history, setHistory] = useState([]);
  const [form, setForm] = useState({
    topic: '', count: 10, frequency: 'weekly', mode: 'approve',
    minDurationMin: 0, skipShorts: true, skipLive: true, enabled: true,
  });
  const [shows, setShows] = useState([]);
  const [picked, setPicked] = useState(new Set());
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    if (!channel?.id) return;
    const d = await api(`/api/channels/${channel.id}/ai-autofill`).catch(() => null);
    if (!d) return;
    setRule(d.rule); setHistory(d.history || []);
    if (d.rule) {
      setForm({
        topic: d.rule.topic || '', count: d.rule.count || 10,
        frequency: d.rule.frequency || 'weekly', mode: d.rule.mode || 'approve',
        minDurationMin: Math.round((d.rule.minDurationSec || 0) / 60),
        skipShorts: d.rule.skipShorts !== false, skipLive: d.rule.skipLive !== false,
        enabled: d.rule.enabled !== false,
      });
    } else {
      setForm((f) => ({ ...f, topic: f.topic || channel.name }));
    }
  }, [channel?.id]); // eslint-disable-line
  useEffect(() => { load(); }, [load]);

  if (!channel) return null;
  const body = () => ({
    topic: form.topic, count: Number(form.count), frequency: form.frequency,
    mode: form.mode, enabled: form.enabled,
    minDurationSec: Number(form.minDurationMin || 0) * 60,
    skipShorts: form.skipShorts, skipLive: form.skipLive,
  });
  const run = (key, fn) => async () => {
    setBusy(key); setError(''); setNotice('');
    try { await fn(); } catch (e) { setError(e.message); } finally { setBusy(''); }
  };

  return (
    <section className="panel ai-panel" aria-label="AI auto-fill">
      <h3>AI Auto-fill — auto-add shows</h3>
      <p className="muted small">
        SetupBox AI finds matching shows for “{channel.name}”, skips duplicates,
        and can top up daily/weekly. Approve each batch, or go full-auto.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
      <div className="form">
        <label>Topic / keywords
          <input value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })}
            placeholder="e.g. Gujarati bhajan" />
        </label>
        <div className="ai-grid">
          <label>How many
            <select value={form.count} onChange={(e) => setForm({ ...form, count: e.target.value })}>
              {[5, 10, 15, 25].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label>Frequency
            <select value={form.frequency} onChange={(e) => setForm({ ...form, frequency: e.target.value })}>
              <option value="once">One-time</option>
              <option value="daily">Daily top-up</option>
              <option value="weekly">Weekly top-up</option>
            </select>
          </label>
          <label>Mode
            <select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
              <option value="approve">Preview &amp; approve</option>
              <option value="auto">Full-auto</option>
            </select>
          </label>
          <label>Min length (min)
            <input type="number" min="0" value={form.minDurationMin}
              onChange={(e) => setForm({ ...form, minDurationMin: e.target.value })} />
          </label>
        </div>
        <label className="pref-row"><span>Skip Shorts</span>
          <span className="switch"><input type="checkbox" checked={form.skipShorts}
            onChange={(e) => setForm({ ...form, skipShorts: e.target.checked })} /><i /></span>
        </label>
        <label className="pref-row"><span>Skip live / premieres</span>
          <span className="switch"><input type="checkbox" checked={form.skipLive}
            onChange={(e) => setForm({ ...form, skipLive: e.target.checked })} /><i /></span>
        </label>
        <label className="pref-row"><span>Auto-fill enabled</span>
          <span className="switch"><input type="checkbox" checked={form.enabled}
            onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /><i /></span>
        </label>
        <div className="row">
          <button type="button" className="btn btn-glass" disabled={!!busy}
            onClick={run('save', async () => {
              const d = await api(`/api/channels/${channel.id}/ai-autofill`, { method: 'PUT', body: body() });
              setRule(d.rule); setNotice('AI Auto-fill settings saved.');
            })}>{busy === 'save' ? 'Saving…' : 'Save settings'}</button>
          <button type="button" className="btn btn-primary" disabled={!!busy}
            onClick={run('preview', async () => {
              await api(`/api/channels/${channel.id}/ai-autofill`, { method: 'PUT', body: body() });
              const d = await api(`/api/channels/${channel.id}/ai-autofill/preview`, { method: 'POST', body: body() });
              setShows(d.shows || []);
              setPicked(new Set((d.shows || []).map((s) => s.videoId || s.youtube_video_id)));
              if (d.warning) setNotice(d.warning);
              else if (!(d.shows || []).length) setNotice('No new shows found — try different keywords.');
            })}>{busy === 'preview' ? 'AI is searching…' : 'Find shows'}</button>
          {form.mode === 'auto' && (
            <button type="button" className="btn btn-glass" disabled={!!busy}
              onClick={run('auto', async () => {
                await api(`/api/channels/${channel.id}/ai-autofill`, { method: 'PUT', body: body() });
                const d = await api(`/api/channels/${channel.id}/ai-autofill/run`, { method: 'POST', body: {} });
                setNotice(d.message); await load(); onChanged?.();
              })}>{busy === 'auto' ? 'Adding…' : 'Run full-auto now'}</button>
          )}
        </div>
      </div>
      {shows.length > 0 && (
        <>
          <p className="muted small">{picked.size} selected</p>
          <ShowPickList shows={shows} picked={picked} setPicked={setPicked} />
          <button type="button" className="btn btn-primary" disabled={!!busy || !picked.size}
            onClick={run('add', async () => {
              const chosen = shows.filter((s) => picked.has(s.videoId || s.youtube_video_id));
              const d = await api(`/api/channels/${channel.id}/ai-autofill/run`,
                { method: 'POST', body: { shows: chosen } });
              setNotice(d.message); setShows([]); await load(); onChanged?.();
            })}>{busy === 'add' ? 'Adding…' : `Add ${picked.size} shows`}</button>
        </>
      )}
      {history.length > 0 && (
        <div className="ai-history">
          <h4>AI history</h4>
          {history.map((h) => (
            <p key={h.id} className="muted small">
              {new Date(h.createdAt).toLocaleString('en-GB')} · {h.source} · {(h.showIds || []).length} shows
              {h.undone ? ' · undone' : ''}
            </p>
          ))}
          <button type="button" className="btn btn-glass btn-sm" disabled={!!busy}
            onClick={run('undo', async () => {
              const d = await api(`/api/channels/${channel.id}/ai-autofill/undo`, { method: 'POST', body: {} });
              setNotice(d.message); await load(); onChanged?.();
            })}>Undo last AI batch</button>
        </div>
      )}
      {rule?.lastRunAt && (
        <p className="muted small">Last AI run: {new Date(rule.lastRunAt).toLocaleString('en-GB')}
          {' '}· added {rule.lastAddedCount ?? 0}</p>
      )}
    </section>
  );
}

export function AiStudioTools({ channel, onChanged, setEditForm }) {
  const [busy, setBusy] = useState('');
  const [out, setOut] = useState(null);
  const [error, setError] = useState('');
  if (!channel) return null;
  const run = (key, fn) => async () => {
    setBusy(key); setError('');
    try { setOut(await fn()); } catch (e) { setError(e.message); } finally { setBusy(''); }
  };
  return (
    <section className="panel ai-panel" aria-label="AI studio tools">
      <h3>AI tools</h3>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button type="button" className="btn btn-glass btn-sm" disabled={!!busy}
          onClick={run('desc', async () => {
            const d = await api('/api/ai/describe', {
              method: 'POST',
              body: { channelId: channel.id, name: channel.name, category: channel.category },
            });
            if (setEditForm) setEditForm((f) => ({ ...f, description: d.description }));
            return { title: 'AI description (filled into the edit form)', body: `${d.description} Tags: ${(d.tags || []).join(', ')}` };
          })}>Write description + tags</button>
        <button type="button" className="btn btn-glass btn-sm" disabled={!!busy}
          onClick={run('sched', async () => {
            const d = await api(`/api/channels/${channel.id}/ai-schedule`, { method: 'POST', body: {} });
            return {
              title: 'AI schedule suggestion',
              body: d.suggestions.map((s) => `${s.time} ${s.label}${s.showTitle ? ` — ${s.showTitle}` : ''}`).join('\n'),
              apply: true,
            };
          })}>Optimise schedule</button>
        <button type="button" className="btn btn-glass btn-sm" disabled={!!busy}
          onClick={run('clean', async () => {
            const d = await api(`/api/channels/${channel.id}/ai-cleanup`);
            return {
              title: 'AI cleanup suggestions',
              body: d.suggestions.length
                ? d.suggestions.map((s) => `• ${s.title}: ${s.reason}`).join('\n')
                : 'All clean — no duplicates or low-quality shows found.',
            };
          })}>Cleanup check</button>
      </div>
      {busy && <p className="muted small">AI is working…</p>}
      {out && (
        <div className="ai-out">
          <strong>{out.title}</strong>
          <pre>{out.body}</pre>
          {out.apply && (
            <button type="button" className="btn btn-primary btn-sm" disabled={!!busy}
              onClick={run('apply', async () => {
                const d = await api(`/api/channels/${channel.id}/ai-schedule`,
                  { method: 'POST', body: { apply: true } });
                onChanged?.();
                return { title: 'Applied', body: d.message };
              })}>Apply AI schedule</button>
          )}
        </div>
      )}
    </section>
  );
}

/** Per-channel notification bell (Guide / Store / Profile list). */
let prefsCache = null;
export function ChannelBell({ channelId, channelName }) {
  const [off, setOff] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    const load = prefsCache
      ? Promise.resolve(prefsCache)
      : api('/api/me/notification-prefs').then((d) => { prefsCache = d.prefs || d; return prefsCache; }).catch(() => null);
    load.then((p) => { if (live && p) setOff(p.channels?.[channelId] === false); });
    return () => { live = false; };
  }, [channelId]);
  if (off === null) return null;
  const toggle = async (e) => {
    e.stopPropagation(); e.preventDefault();
    setBusy(true);
    try {
      const d = await api('/api/me/notifications/channel', {
        method: 'POST', body: { channelId, enabled: off },
      });
      prefsCache = d.prefs;
      setOff(d.prefs?.channels?.[channelId] === false);
    } catch { /* keep state */ } finally { setBusy(false); }
  };
  return (
    <button type="button" className={`fav-btn channel-bell ${off ? 'off' : 'on'}`}
      disabled={busy} onClick={toggle}
      aria-pressed={!off}
      aria-label={`${off ? 'Turn on' : 'Turn off'} notifications for ${channelName || 'this channel'}`}
      title={off ? 'Notifications off for this channel' : 'Notifications on for this channel'}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8" />
        <path d="M10 21a2 2 0 0 0 4 0" />
        {off && <path d="M4 4l16 16" />}
      </svg>
    </button>
  );
}

export function AiHome({ user }) {
  const navigate = useNavigate();
  const settings = useGlobalSettings();
  const ai = settings?.ai || {};
  const [mine, setMine] = useState(() => {
    try { return JSON.parse(localStorage.getItem('stb_ai_prefs') || '{}'); } catch { return {}; }
  });
  const setMinePref = (key, on) => {
    const next = { ...mine, [key]: on };
    setMine(next);
    try { localStorage.setItem('stb_ai_prefs', JSON.stringify(next)); } catch { /* ignore */ }
  };
  const showRecs = ai.enabled !== false && ai.recommendations !== false && mine.recommendations !== false;
  const showSearch = ai.enabled !== false && ai.smartSearch !== false && mine.smartSearch !== false;
  const [recs, setRecs] = useState([]);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!user || !showRecs) return;
    const prefs = loadPrefs();
    const qs = new URLSearchParams({
      favourites: JSON.stringify(prefs.favourites || []),
      recent: JSON.stringify(prefs.recentChannels || []),
    });
    api(`/api/ai/recommendations?${qs}`)
      .then((d) => setRecs(d.recommendations || [])).catch(() => {});
  }, [user?.id]); // eslint-disable-line
  if (!user) return null;
  const search = async (e) => {
    e.preventDefault(); setBusy(true); setError('');
    try {
      setResults(await api('/api/ai/search', { method: 'POST', body: { query } }));
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const openChannel = (c) => {
    try {
      localStorage.setItem('stb_phone_tv', JSON.stringify({ channelId: c.id, mode: 'live' }));
    } catch { /* ignore */ }
    navigate('/watch');
  };
  return (
    <section className="home-rows ai-home" aria-label="AI recommendations">
      <div className="section-head">
        <p className="eyebrow">SetupBox AI (built-in)</p>
        <h2>For you</h2>
      </div>
      <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
        <label className="pref-row" style={{ border: 0, padding: 0 }}>
          <span>AI recommendations for me</span>
          <span className="switch">
            <input type="checkbox" checked={mine.recommendations !== false}
              aria-label="AI recommendations for me"
              onChange={(e) => setMinePref('recommendations', e.target.checked)} />
            <i aria-hidden="true" />
          </span>
        </label>
        <label className="pref-row" style={{ border: 0, padding: 0 }}>
          <span>AI smart search for me</span>
          <span className="switch">
            <input type="checkbox" checked={mine.smartSearch !== false}
              aria-label="AI smart search for me"
              onChange={(e) => setMinePref('smartSearch', e.target.checked)} />
            <i aria-hidden="true" />
          </span>
        </label>
      </div>
      {showSearch && (
        <form className="ai-search" onSubmit={search}>
          <input value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder="Smart search — funny Gujarati comedy for evening"
            aria-label="AI smart search" />
          <button className="btn btn-primary" disabled={busy || !query.trim()}>
            {busy ? 'Searching…' : 'Ask AI'}
          </button>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {results && (
        <div className="ai-results">
          {results.channels.length === 0 && results.shows.length === 0
            && <p className="muted">Nothing matched — try different words, or create it with AI in Studio.</p>}
          {results.channels.map(({ channel: c }) => (
            <button key={c.id} type="button" className="home-chan-chip" onClick={() => openChannel(c)}>
              {c.logoUrl && <img className="ai-chip-logo" src={c.logoUrl} alt="" />}
              <span>{c.channelNumber ?? ''} {c.name}<small>{c.category || c.description || ''}</small></span>
            </button>
          ))}
          {results.shows.slice(0, 6).map(({ show: sh, channelName }) => (
            <p key={sh.id} className="muted small">▶ {sh.title} <span>· {channelName}</span></p>
          ))}
        </div>
      )}
      {showRecs && recs.length === 0 && (
        <p className="muted">Watch or favourite a few channels and AI picks will appear here.</p>
      )}
      {showRecs && recs.length > 0 && (
        <div className="ai-rec-row">
          {recs.map(({ channel: c, why }) => (
            <button key={c.id} type="button" className="home-chan-chip" onClick={() => openChannel(c)}>
              {c.logoUrl && <img className="ai-chip-logo" src={c.logoUrl} alt="" />}
              <span>{c.channelNumber ?? ''} {c.name}<small>{why}</small></span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

export function AiHelp() {
  const settings = useGlobalSettings();
  const [q, setQ] = useState('');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const ask = async (e) => {
    e.preventDefault(); setBusy(true);
    try {
      const d = await api('/api/ai/help', { method: 'POST', body: { question: q } });
      setAnswer(d.answer);
    } catch (err) { setAnswer(err.message); } finally { setBusy(false); }
  };
  if (settings?.ai?.enabled === false || settings?.ai?.helpAssistant === false) return null;
  return (
    <section className="panel ai-panel" aria-label="AI help">
      <h2>Ask SetupBox AI</h2>
      <p className="muted small">How-to help in English or Hinglish — e.g. “awaaz kam kaise karu?” or “how do I become an uploader?”</p>
      <form className="ai-search" onSubmit={ask}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask anything…" aria-label="Ask AI help" />
        <button className="btn btn-primary" disabled={busy || !q.trim()}>{busy ? '…' : 'Ask'}</button>
      </form>
      {answer && <p className="notice" role="status">{answer}</p>}
    </section>
  );
}

/** v10.5 Studio panel: logo maker, name writer, premium builder, auto-refresh. */
export function AiSmartPanel({ channel, onChanged, setEditForm }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [styles, setStyles] = useState([]);
  const [names, setNames] = useState(null);
  const [premium, setPremium] = useState(null);
  const [refresh, setRefresh] = useState(null);
  const [history, setHistory] = useState([]);
  const [refreshMode, setRefreshMode] = useState('approve');
  const [refreshOn, setRefreshOn] = useState(true);
  useEffect(() => {
    if (!channel?.id) return;
    api(`/api/channels/${channel.id}/ai-refresh`).then((d) => {
      setHistory(d.history || []);
      if (d.rule) { setRefreshOn(d.rule.refreshEnabled !== false); setRefreshMode(d.rule.refreshMode || 'approve'); }
    }).catch(() => {});
  }, [channel?.id]);
  if (!channel) return null;
  const run = (key, fn) => async () => {
    setBusy(key); setError(''); setNotice('');
    try { await fn(); } catch (e) {
      setError(e.status === 404 ? 'Smart AI is updating on the server — redeploy the backend (new Lightsail deployment), then try again.' : e.message);
    } finally { setBusy(''); }
  };
  return (
    <section className="panel ai-panel" aria-label="Smart AI channel tools">
      <h3>Smart AI — logo, names, Premium, auto-refresh</h3>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-glass btn-sm" disabled={!!busy}
          onClick={run('logo', async () => {
            const d = await api('/api/ai/logo-maker', { method: 'POST',
              body: { name: channel.name, category: channel.category, roll: Math.floor(Math.random() * 6) } });
            setStyles(d.styles || []);
          })}>Make logo + banner</button>
        <button type="button" className="btn btn-glass btn-sm" disabled={!!busy}
          onClick={run('names', async () => {
            const d = await api('/api/ai/name-writer', { method: 'POST',
              body: { idea: channel.name, category: channel.category } });
            setNames(d);
            if (setEditForm && d.description) setEditForm((f) => ({ ...f, description: d.description }));
          })}>Name + tagline writer</button>
        <button type="button" className="btn btn-glass btn-sm" disabled={!!busy}
          onClick={run('premium', async () => {
            const d = await api(`/api/channels/${channel.id}/ai-premium`, { method: 'POST', body: {} });
            setPremium(d.suggestion);
          })}>Premium suggestion</button>
        <button type="button" className="btn btn-glass btn-sm" disabled={!!busy}
          onClick={run('refresh-preview', async () => {
            const d = await api(`/api/channels/${channel.id}/ai-refresh/preview`, { method: 'POST', body: {} });
            setRefresh(d); if (d.warning) setNotice(d.warning);
          })}>Preview weekly refresh</button>
      </div>
      {busy && <p className="muted small">Smart AI is working…</p>}
      {styles.length > 0 && (
        <div className="ai-logo-styles">
          {styles.map((st) => (
            <span key={st.id} className="ai-logo-style">
              <img src={st.logoUrl} alt="" /><small>{st.label}</small>
              <a className="btn btn-glass btn-sm" download="setupbox-logo.svg" href={st.logoUrl}>Logo</a>
              <a className="btn btn-glass btn-sm" download="setupbox-banner.svg" href={st.bannerUrl}>Banner</a>
            </span>
          ))}
        </div>
      )}
      {names && (
        <div className="ai-out"><strong>Name options</strong>
          <p>{names.nameOptions?.join(' · ')}</p>
          <p className="muted small">{names.tagline} · Tags: {(names.tags || []).join(', ')}</p>
        </div>
      )}
      {premium && (
        <div className="ai-premium-box">
          <strong>{premium.recommended ? 'AI says: make it Premium' : 'AI says: keep it free'}</strong>
          <p className="muted small">{premium.reason} {premium.priceLabel || ''}</p>
          <button type="button" className="btn btn-primary btn-sm" disabled={!!busy}
            onClick={run('premium-apply', async () => {
              const d = await api(`/api/channels/${channel.id}/ai-premium`,
                { method: 'POST', body: { apply: true } });
              setNotice(d.message); onChanged?.();
            })}>Apply suggestion</button>
        </div>
      )}
      <label className="pref-row"><span>Weekly AI auto-refresh</span>
        <span className="switch"><input type="checkbox" checked={refreshOn}
          onChange={(e) => setRefreshOn(e.target.checked)} /><i /></span></label>
      <label>Refresh mode
        <select value={refreshMode} onChange={(e) => setRefreshMode(e.target.value)}>
          <option value="approve">Suggest — I approve</option>
          <option value="auto">Full-auto</option>
        </select></label>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-glass btn-sm" disabled={!!busy}
          onClick={run('refresh-save', async () => {
            await api(`/api/channels/${channel.id}/ai-refresh`,
              { method: 'PUT', body: { enabled: refreshOn, mode: refreshMode } });
            setNotice('Auto-refresh settings saved.');
          })}>Save refresh settings</button>
        {refresh && (
          <button type="button" className="btn btn-primary btn-sm" disabled={!!busy}
            onClick={run('refresh-run', async () => {
              const d = await api(`/api/channels/${channel.id}/ai-refresh/run`, { method: 'POST', body: {} });
              setNotice(d.message); setRefresh(null); onChanged?.();
            })}>Apply refresh now</button>
        )}
        <button type="button" className="btn btn-glass btn-sm" disabled={!!busy}
          onClick={run('refresh-undo', async () => {
            const d = await api(`/api/channels/${channel.id}/ai-refresh/undo`, { method: 'POST', body: {} });
            setNotice(d.message); onChanged?.();
          })}>Undo last refresh</button>
      </div>
      {refresh && <p className="muted small">{refresh.summary}
        {' '}Add: {(refresh.add || []).slice(0, 5).map((x) => `${x.title} (${x.aiScore})`).join(' · ') || 'none'}</p>}
      {history.length > 0 && (
        <div className="ai-history"><h4>Refresh history</h4>
          {history.slice(0, 5).map((h) => (
            <p key={h.id} className="muted small">{new Date(h.createdAt).toLocaleString('en-GB')}
              {' '}· {h.status} · {h.summary}{h.undone ? ' · undone' : ''}</p>
          ))}
        </div>
      )}
    </section>
  );
}
