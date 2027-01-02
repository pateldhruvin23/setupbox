import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from './api.js';

/* Telnexa v11.3.0 — PIN gate for Studio/Advertise, PIN settings,
   reminders inbox page, shared text cleanup. */
const OLD_BRAND = ['Setup', 'Box'].join('');
export const cleanBrand = (s) => String(s || '').split(`${OLD_BRAND} AI`).join('Telnexa AI').split(OLD_BRAND).join('Telnexa');
const unlockKey = (uid) => `telnexa_pin_unlock_${uid}`;
const UNLOCK_MS = 30 * 60 * 1000;
export function pinUnlocked(uid) {
  try { return Date.now() - Number(sessionStorage.getItem(unlockKey(uid)) || 0) < UNLOCK_MS; }
  catch { return false; }
}
function markUnlocked(uid) {
  try { sessionStorage.setItem(unlockKey(uid), String(Date.now())); } catch { /* ignore */ }
}

/* v11.4.9: PIN entry on EVERY device (phone, tablet, laptop, TV
   browser): masked field + eye show/hide toggle + big on-screen
   numeric keypad, so it works even where no keyboard appears.
   Lockout/security unchanged (server-side). */
export function PinInput({ value, onChange, label = 'PIN', autoFocus = false }) {
  const [show, setShow] = useState(false);
  const set = (v) => onChange(String(v).replace(/\D/g, '').slice(0, 6));
  const press = (k) => {
    if (k === '⌫') set(value.slice(0, -1));
    else if (k === 'C') set('');
    else set(value + k);
  };
  return (
    <div className="pin-entry">
      <label>{label}
        <span className="pin-field">
          <input required inputMode="numeric" autoComplete="off" autoFocus={autoFocus}
            enterKeyHint="go" pattern="[0-9]{4,6}" maxLength={6}
            type={show ? 'text' : 'password'} className="pin-input"
            value={value} placeholder="••••" aria-label={label}
            onChange={(e) => set(e.target.value)} />
          <button type="button" className="pin-eye" aria-pressed={show}
            aria-label={show ? 'Hide PIN' : 'Show PIN'} title={show ? 'Hide PIN' : 'Show PIN'}
            onClick={() => setShow(!show)}>{show ? '🙈' : '👁️'}</button>
        </span>
      </label>
      <div className="pin-keypad" role="group" aria-label="PIN keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'].map((k) => (
          <button type="button" key={k} className="pin-key"
            aria-label={k === '⌫' ? 'Delete last digit' : k === 'C' ? 'Clear PIN' : `Digit ${k}`}
            onClick={() => press(k)}>{k}</button>
        ))}
      </div>
      <div className="pin-dots" aria-hidden="true">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <i key={i} className={i < value.length ? 'on' : ''} />
        ))}
      </div>
    </div>
  );
}

export function PinGate({ user, label = 'this section', children }) {
  const [state, setState] = useState('loading'); // loading|open|locked|setup
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!user) { setState('open'); return; }
    if (pinUnlocked(user.id)) { setState('open'); return; }
    let dead = false;
    api('/api/profile/pin')
      .then((d) => { if (!dead) setState(d.hasPin ? 'locked' : 'setup'); })
      .catch(() => { if (!dead) setState(user.hasAccessPin ? 'locked' : 'setup'); });
    return () => { dead = true; };
  }, [user?.id]); // eslint-disable-line
  if (!user || state === 'open') return children;
  if (state === 'loading') return (
    <main className="page narrow center page-in"><section className="panel pin-gate" aria-busy="true">
      <h1>🔒 {label}</h1><p className="muted">Checking PIN security…</p>
    </section></main>
  );
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError('');
    try {
      if (state === 'setup') {
        await api('/api/profile/pin', { method: 'POST', body: { password, pin } });
      } else {
        await api('/api/profile/pin/verify', { method: 'POST', body: { pin } });
      }
      markUnlocked(user.id); setState('open');
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <main className="page narrow center page-in">
      <section className="panel pin-gate" aria-label={`${label} PIN`}>
        <div className="pin-gate-icon" aria-hidden="true">🔒</div>
        <h1>{state === 'setup' ? `Set a PIN for ${label}` : `${label} is PIN locked`}</h1>
        <p className="muted">{state === 'setup'
          ? 'Choose a 4–6 digit PIN. Studio and Advertise will ask for it, so nobody else on this device can open them. Confirm with your account password.'
          : 'Enter your PIN to continue. It stays unlocked for 30 minutes in this tab.'}</p>
        {error && <p className="error" role="alert">{error}</p>}
        <form className="form pin-form" onSubmit={submit}>
          {state === 'setup' && (
            <label>Account password
              <input type="password" required autoComplete="current-password" value={password}
                onChange={(e) => setPassword(e.target.value)} placeholder="Your account password" />
            </label>
          )}
          <PinInput value={pin} onChange={setPin} autoFocus
            label={state === 'setup' ? 'New PIN (4–6 digits)' : 'PIN'} />
          <button className="btn btn-primary full" disabled={busy || pin.length < 4}>
            {busy ? 'Checking…' : state === 'setup' ? 'Save PIN & open' : 'Unlock'}
          </button>
        </form>
        <p className="muted small">Forgot your PIN? Reset it in <Link className="inline-link" to="/profile">Profile → PIN security</Link> using your account password.</p>
      </section>
    </main>
  );
}

export function PinSettings({ user, setUser }) {
  const [hasPin, setHasPin] = useState(!!user?.hasAccessPin);
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  useEffect(() => { api('/api/profile/pin').then((d) => setHasPin(!!d.hasPin)).catch(() => {}); }, []);
  const run = async (key, fn) => {
    setBusy(key); setError(''); setMsg('');
    try { const d = await fn(); setMsg(d.message || 'Done.'); setHasPin(!!d.hasPin);
      if (d.user) setUser?.(d.user); setPassword(''); setPin('');
      try { sessionStorage.removeItem(unlockKey(user.id)); } catch { /* ignore */ }
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  };
  return (
    <section className="panel pin-settings" aria-label="PIN security">
      <h2>🔒 PIN security <span className={hasPin ? 'verified-badge' : 'viewonly-badge'}>{hasPin ? 'PIN on' : 'No PIN yet'}</span></h2>
      <p className="muted small">Studio and Advertise ask for this PIN before opening. Setting, changing or removing it needs your account password.</p>
      {error && <p className="error" role="alert">{error}</p>}
      {msg && <p className="notice banner" role="status">{msg}</p>}
      <form className="form pin-settings-form" onSubmit={(e) => { e.preventDefault();
        run('save', () => api('/api/profile/pin', { method: 'POST', body: { password, pin } })); }}>
        <label>Account password
          <input type="password" required autoComplete="current-password" value={password}
            onChange={(e) => setPassword(e.target.value)} placeholder="Confirm it's you" />
        </label>
        <PinInput value={pin} onChange={setPin}
          label={hasPin ? 'New PIN (4–6 digits)' : 'PIN (4–6 digits)'} />
        <div className="row">
          <button className="btn btn-primary" disabled={busy === 'save' || pin.length < 4}>
            {busy === 'save' ? 'Saving…' : hasPin ? 'Change PIN' : 'Set PIN'}
          </button>
          {hasPin && (
            <button type="button" className="btn btn-danger-ghost" disabled={busy === 'remove' || !password}
              onClick={() => run('remove', () => api('/api/profile/pin', { method: 'DELETE', body: { password } }))}>
              {busy === 'remove' ? 'Removing…' : 'Remove PIN'}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

const KIND = { reminder: '🔔 Reminder', announcement: '📣 Announcement', offer: '🎁 Offer', ad: '📺 Ad' };
export function RemindersPage({ user }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all');
  const [openId, setOpenId] = useState('');
  const load = () => api('/api/inbox').then((d) => setItems(d.items || []))
    .catch((e) => { setError(e.message); setItems([]); });
  useEffect(() => { if (user) load(); }, [user?.id]); // eslint-disable-line
  if (!user) return (
    <main className="page narrow center page-in"><section className="panel pin-gate">
      <h1>🔔 Reminders</h1><p className="muted">Login to see your reminders, offers and announcements.</p>
      <Link className="btn btn-primary" to="/login?next=%2Freminders">Login</Link>
    </section></main>
  );
  const shown = (items || []).filter((i) => filter === 'all' || i.kind === filter
    || (filter === 'offer' && i.kind === 'ad'));
  return (
    <main className="page page-in reminders-page">
      <div className="page-head section-head"><div>
        <p className="eyebrow">🔔 Inbox</p><h1>Reminders &amp; updates</h1>
        <p className="muted">Your show reminders, offers and announcements — newest first, all the way back.</p>
      </div></div>
      <div className="row inbox-filters" role="group" aria-label="Filter inbox">
        {[['all', 'All'], ['reminder', '🔔 Reminders'], ['announcement', '📣 Announcements'], ['offer', '🎁 Offers']].map(([k, label]) => (
          <button key={k} type="button" className={`btn btn-sm ${filter === k ? 'btn-primary' : 'btn-glass'}`}
            aria-pressed={filter === k} onClick={() => setFilter(k)}>{label}</button>
        ))}
      </div>
      {error && <p className="error" role="alert">{error} <button className="btn btn-glass btn-sm" onClick={load}>Retry</button></p>}
      {items === null && <p className="muted" aria-busy="true">Loading your inbox…</p>}
      {items !== null && shown.length === 0 && (
        <section className="panel"><h2>Nothing here yet</h2>
          <p className="muted">Tap the bell next to an upcoming show in the Guide to add a reminder. Offers and announcements will appear here too.</p>
          <Link className="btn btn-primary" to="/guide">Open Guide</Link></section>
      )}
      <div className="inbox-list">
        {shown.map((i) => {
          const open = openId === i.id;
          const long = (i.text || '').length > 140;
          return (
            <article key={i.id} className={`inbox-card kind-${i.kind}`}>
              {i.mediaUrl && i.mediaType !== 'video' && (
                <img className="inbox-thumb" src={i.mediaUrl} alt="" loading="lazy"
                  onError={(e) => { e.currentTarget.style.display = 'none'; }} />
              )}
              <div className="inbox-body">
                <span className="inbox-kind">{KIND[i.kind] || i.kind}
                  {i.createdAt && <small> · {new Date(i.createdAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</small>}
                </span>
                <strong>{cleanBrand(i.title)}</strong>
                {i.text && <p className={open ? '' : 'clamp-2'}>{cleanBrand(i.text)}</p>}
                <div className="row">
                  {long && <button type="button" className="btn btn-glass btn-sm"
                    aria-expanded={open} onClick={() => setOpenId(open ? '' : i.id)}>
                    {open ? 'Show less' : 'Read more'}</button>}
                  {i.url && (i.url.startsWith('/')
                    ? <Link className="btn btn-primary btn-sm" to={i.url}>{i.ctaLabel || 'Open'}</Link>
                    : <a className="btn btn-primary btn-sm" href={i.url} target="_blank" rel="noreferrer">{i.ctaLabel || 'Open'}</a>)}
                  {i.kind === 'reminder' && i.reminder?.id && (
                    <button type="button" className="btn btn-danger-ghost btn-sm" onClick={async () => {
                      await api(`/api/reminders/${i.reminder.id}`, { method: 'DELETE' }).catch(() => {}); load();
                    }}>Delete reminder</button>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </main>
  );
}
