import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { api } from './api.js';

/* Telnexa v11.4.6 — Google Sign-In button, Turnstile widget, admin
 * TOTP 2FA profile section, slow-query admin card. Google client ID and
 * Turnstile site key are PUBLIC by design (VITE_*); every check that
 * matters happens server-side. Unset env = nothing renders. */

export const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || '';
export const TURNSTILE_SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY || '';

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const el = document.createElement('script');
    el.src = src; el.async = true; el.defer = true;
    el.onload = resolve; el.onerror = reject;
    document.head.appendChild(el);
    return undefined;
  });
}

export function GoogleButton({ onCredential, onError }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!GOOGLE_CLIENT_ID || !ref.current) return undefined;
    let dead = false;
    loadScript('https://accounts.google.com/gsi/client').then(() => {
      if (dead || !window.google?.accounts?.id || !ref.current) return;
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: (resp) => { if (resp?.credential) onCredential(resp.credential); },
      });
      window.google.accounts.id.renderButton(ref.current, {
        theme: 'outline', size: 'large', width: 320, text: 'continue_with',
      });
    }).catch(() => onError?.('Google Sign-In could not load'));
    return () => { dead = true; };
  }, [onCredential, onError]);
  if (!GOOGLE_CLIENT_ID) return null;
  return (
    <div className="v1146-google">
      <div className="v1146-or"><span>or</span></div>
      <div ref={ref} aria-label="Continue with Google" />
    </div>
  );
}

export function TurnstileWidget({ onToken }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || !ref.current) return undefined;
    let dead = false; let widgetId = null;
    loadScript('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit')
      .then(() => {
        if (dead || !window.turnstile || !ref.current) return;
        widgetId = window.turnstile.render(ref.current, {
          sitekey: TURNSTILE_SITE_KEY,
          callback: (token) => onToken(token),
          'expired-callback': () => onToken(''),
          'error-callback': () => onToken(''),
        });
      }).catch(() => {});
    return () => {
      dead = true;
      if (widgetId && window.turnstile) window.turnstile.remove(widgetId);
    };
  }, [onToken]);
  if (!TURNSTILE_SITE_KEY) return null;
  return <div ref={ref} className="v1146-turnstile" aria-label="Bot check" />;
}

export function TwoFactorSection({ user, setUser }) {
  const [enabled, setEnabled] = useState(!!user?.twoFactorEnabled);
  const [backupLeft, setBackupLeft] = useState(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState(null); // {secret, otpauthUrl, qr}
  const [backupCodes, setBackupCodes] = useState([]);
  const [msg, setMsg] = useState(''); const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const staff = user?.isStaff || user?.isSuperAdmin
    || ['super_admin', 'admin', 'employee'].includes(user?.role);
  useEffect(() => {
    api('/api/profile/2fa').then((d) => {
      setEnabled(!!d.enabled); setBackupLeft(d.backupCodesLeft);
    }).catch(() => {});
  }, []);
  if (!staff && !enabled) return null;
  const run = async (fn) => {
    setBusy(true); setError(''); setMsg('');
    try { await fn(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const startSetup = () => run(async () => {
    const d = await api('/api/profile/2fa/setup', { method: 'POST', body: { password } });
    const qr = await QRCode.toDataURL(d.otpauthUrl, { width: 220, margin: 1 }).catch(() => '');
    setSetup({ ...d, qr }); setMsg(d.message);
  });
  const confirm = () => run(async () => {
    const d = await api('/api/profile/2fa/confirm', { method: 'POST', body: { code } });
    setEnabled(true); setSetup(null); setBackupCodes(d.backupCodes || []);
    setBackupLeft((d.backupCodes || []).length); setMsg(d.message);
    if (d.user) setUser?.(d.user);
  });
  const disable = () => run(async () => {
    const d = await api('/api/profile/2fa/disable', { method: 'POST', body: { password, code } });
    setEnabled(false); setBackupCodes([]); setMsg('Two-factor is off.');
    if (d.user) setUser?.(d.user);
  });
  return (
    <section className="panel pin-settings" aria-label="Two-factor authentication">
      <h2>🛡 Two-factor (2FA) <span className={enabled ? 'verified-badge' : 'viewonly-badge'}>
        {enabled ? '2FA on' : 'Off'}</span></h2>
      <p className="muted small">
        Admin accounts: after your password, Telnexa asks for a 6-digit code
        from Google Authenticator/Authy. Nothing is enforced until you
        confirm a code, so setup cannot lock you out.
        {enabled && backupLeft != null ? ` Backup codes left: ${backupLeft}.` : ''}
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {msg && <p className="muted small">{msg}</p>}
      {backupCodes.length > 0 && (
        <div className="v1146-backup">
          <strong>Save these backup codes now (shown once):</strong>
          <code>{backupCodes.join('  ')}</code>
        </div>
      )}
      {!enabled && !setup && (
        <div className="form">
          <label>Account password
            <input type="password" autoComplete="current-password" value={password}
              onChange={(e) => setPassword(e.target.value)} /></label>
          <button type="button" className="btn btn-primary" disabled={busy || !password}
            onClick={startSetup}>Set up 2FA</button>
        </div>
      )}
      {!enabled && setup && (
        <div className="form">
          {setup.qr && <img src={setup.qr} alt="Scan with your authenticator app" width="220" height="220" />}
          <p className="muted small">Or type this secret: <code>{setup.secret}</code></p>
          <label>6-digit code from the app
            <input inputMode="numeric" autoComplete="one-time-code" value={code}
              onChange={(e) => setCode(e.target.value)} /></label>
          <button type="button" className="btn btn-primary" disabled={busy || code.length < 6}
            onClick={confirm}>Confirm and turn 2FA on</button>
        </div>
      )}
      {enabled && (
        <div className="form">
          <label>Account password
            <input type="password" autoComplete="current-password" value={password}
              onChange={(e) => setPassword(e.target.value)} /></label>
          <label>Authenticator or backup code
            <input autoComplete="one-time-code" value={code}
              onChange={(e) => setCode(e.target.value)} /></label>
          <button type="button" className="btn" disabled={busy || !password || !code}
            onClick={disable}>Turn 2FA off</button>
        </div>
      )}
    </section>
  );
}

export function SlowQueriesCard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api('/api/admin/health/slow-queries').then(setData)
      .catch((e) => setError(e.message));
  }, []);
  const table = (title, rows) => (
    <>
      <h4>{title}</h4>
      {rows?.length ? (
        <ul className="adm-mini">{rows.slice(0, 10).map((r) => (
          <li key={r.key}>
            <span className="grow">{r.key}
              <small>{r.count} runs · avg {r.avgMs}ms · slow {r.slowCount}</small></span>
            <strong>{r.maxMs}ms max</strong>
          </li>
        ))}</ul>
      ) : <p className="adm-muted">Nothing recorded yet this run.</p>}
    </>
  );
  return (
    <section className="adm-card">
      <h3>Slow queries &amp; endpoints</h3>
      {error && <p className="adm-muted">{error}</p>}
      {!data && !error && <p className="adm-muted">Loading…</p>}
      {data && (
        <>
          <p className="adm-muted">
            Threshold {data.thresholdMs}ms · {data.trackedQueries} query shapes ·{' '}
            {data.trackedEndpoints} endpoints tracked. {data.note}
          </p>
          {table('Slowest database queries (sanitised)', data.slowestQueries)}
          {table('Slowest API endpoints', data.slowestEndpoints)}
        </>
      )}
    </section>
  );
}
