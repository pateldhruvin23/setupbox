import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api } from './api.js';
import {
  getPushState, enablePush, disablePush, pushSupported,
  isIosDevice, isStandaloneApp,
} from './v6.js';

/**
 * Web Push UI (v6): profile Notifications section + a one-time,
 * dismissible prompt banner after login.
 * Backend: GET /api/push/config, POST/DELETE /api/push/subscribe,
 * GET/PUT /api/me/notification-prefs.
 */
const Icon = ({ d, size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d.split('|').map((p, i) => <path key={i} d={p} />)}
  </svg>
);
const I = {
  bell: 'M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8|M10 21a2 2 0 0 0 4 0',
  x: 'M6 6l12 12|M18 6L6 18',
  check: 'M4 12.5l5 5L20 6.5',
  phone: 'M8 2h8v20H8z|M12 18h.01',
};

const PREF_ROWS = [
  ['newUploads', 'New uploads', 'When a channel you follow adds a new show or a followed YouTube channel uploads.'],
  ['reminders', 'Show reminders', 'Before a show you set a reminder for is about to start.'],
  ['announcements', 'Announcements', 'Occasional news from SetupBox.'],
  ['offers', 'Offers & ads', 'Homepage offers and promotions.'],
  ['aiAdds', 'AI auto-adds', 'When SetupBox AI adds shows to your channels.'],
];

export function NotificationSettings() {
  const [state, setState] = useState(null);
  const [prefs, setPrefs] = useState({ master: true, newUploads: true, reminders: true, announcements: true, offers: true, aiAdds: true, channels: {} });
  const [myChannels, setMyChannels] = useState([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const refresh = useCallback(async () => {
    const [pushState, prefData, chanData] = await Promise.all([
      getPushState().catch(() => null),
      api('/api/me/notification-prefs').catch(() => null),
      api('/api/channels').catch(() => null),
    ]);
    if (chanData?.channels) setMyChannels(chanData.channels);
    if (pushState) setState(pushState);
    const p = prefData?.prefs || prefData;
    if (p && typeof p === 'object') {
      setPrefs({
        master: p.master !== false,
        newUploads: p.newUploads !== false,
        reminders: p.reminders !== false,
        announcements: p.announcements !== false,
        offers: p.offers !== false,
        aiAdds: p.aiAdds !== false,
        channels: p.channels || {},
      });
    }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  const run = (key, fn, done) => async () => {
    setBusy(key); setError(''); setNotice('');
    try {
      await fn();
      await refresh();
      if (done) setNotice(done);
      try { localStorage.setItem('stb_push_asked', '1'); } catch { /* ignore */ }
    } catch (err) {
      setError(err.message || 'Something went wrong.');
      refresh();
    } finally { setBusy(''); }
  };

  const setPref = async (key, value) => {
    const next = { ...prefs, [key]: value };
    setPrefs(next); setError('');
    try {
      await api('/api/me/notification-prefs', { method: 'PUT', body: next });
    } catch (err) {
      setPrefs(prefs);
      setError(err.message || 'Could not save notification preferences.');
    }
  };

  const supported = state?.supported ?? pushSupported();
  const iosNeedsInstall = state?.iosNeedsInstall ?? (isIosDevice() && !isStandaloneApp());
  const configured = state?.configured;
  const permission = state?.permission || 'default';
  const subscribed = !!state?.subscribed;

  const statusLine = !supported && !iosNeedsInstall
    ? 'Not supported in this browser'
    : iosNeedsInstall
      ? 'Add SetupBox to your Home Screen first'
      : configured === false
        ? 'Not configured on the server yet'
        : subscribed
          ? 'On — this device will receive notifications'
          : permission === 'denied'
            ? 'Blocked in browser settings'
            : 'Off on this device';

  return (
    <section className="panel" aria-label="Notifications">
      <h2><Icon d={I.bell} size={19} /> Notifications</h2>
      <p className="muted small">
        Push notifications reach this device even when SetupBox is closed —
        new uploads, show reminders and announcements.
      </p>
      <div className="push-status" role="status">
        <span className={`push-dot ${subscribed ? 'on' : ''}`} aria-hidden="true" />
        <span><strong>{statusLine}</strong>
          <small>
            {supported ? 'This browser supports push. ' : ''}
            Permission: {permission}.{' '}
            {configured === true ? 'Server push is configured.' : configured === false ? 'Server push is not set up yet.' : ''}
          </small>
        </span>
      </div>

      {iosNeedsInstall && (
        <div className="push-ios">
          <Icon d={I.phone} size={20} />
          <p>
            On iPhone and iPad, push notifications only work from the installed app.
            Tap <strong>Share</strong> in Safari, then <strong>Add to Home Screen</strong>,
            open SetupBox from there and come back to this page to enable notifications.
          </p>
        </div>
      )}
      {!supported && !iosNeedsInstall && (
        <p className="muted small">
          This browser does not support Web Push. Try Chrome, Edge, Firefox, or
          SetupBox installed on your Home Screen.
        </p>
      )}
      {supported && configured === false && (
        <p className="muted small">
          Push is not configured on the server yet, so notifications cannot be
          enabled right now. Your preferences below are still saved.
        </p>
      )}
      {permission === 'denied' && supported && (
        <p className="muted small">
          Notifications are blocked for this site. Allow them in your browser
          or device settings, then tap Enable again.
        </p>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}

      <div className="row push-actions">
        {subscribed ? (
          <button type="button" className="btn btn-glass" disabled={busy === 'disable'}
            onClick={run('disable', disablePush, 'Notifications turned off on this device.')}>
            {busy === 'disable' ? 'Turning off…' : 'Disable on this device'}
          </button>
        ) : (
          <button type="button" className="btn btn-primary"
            disabled={busy === 'enable' || !supported || iosNeedsInstall || configured === false}
            onClick={run('enable', enablePush, 'Notifications are on for this device.')}>
            {busy === 'enable' ? 'Enabling…' : 'Enable notifications'}
          </button>
        )}
      </div>

      <label className="pref-row pref-row--master">
        <span>All notifications<small>Master switch — off stops every notification, whatever the switches below say.</small></span>
        <span className="switch">
          <input type="checkbox" checked={!!prefs.master} aria-label="All notifications"
            onChange={(e) => setPref('master', e.target.checked)} />
          <i aria-hidden="true" />
        </span>
      </label>
      <div className="pref-list">
        {PREF_ROWS.map(([key, label, hint]) => (
          <label key={key} className="pref-row">
            <span>{label}<small>{hint}</small></span>
            <span className="switch">
              <input type="checkbox" checked={!!prefs[key]}
                aria-label={label}
                onChange={(e) => setPref(key, e.target.checked)} />
              <i aria-hidden="true" />
            </span>
          </label>
        ))}
      </div>
      {myChannels.length > 0 && (
        <>
          <h3>Per-channel notifications</h3>
          <p className="muted small">Turn a channel off here (or with its bell in Guide/Store) and it will never notify you.</p>
          <div className="pref-list">
            {myChannels.map((c) => {
              const on = prefs.channels?.[c.id] !== false;
              return (
                <label key={c.id} className="pref-row">
                  <span>{c.channelNumber ?? ''} {c.name}<small>{c.myRole || ''}</small></span>
                  <span className="switch">
                    <input type="checkbox" checked={on}
                      aria-label={`Notifications for ${c.name}`}
                      onChange={async (e) => {
                        const next = { ...prefs, channels: { ...(prefs.channels || {}) } };
                        if (e.target.checked) delete next.channels[c.id];
                        else next.channels[c.id] = false;
                        setPrefs(next);
                        try {
                          await api('/api/me/notifications/channel', {
                            method: 'POST', body: { channelId: c.id, enabled: e.target.checked },
                          });
                        } catch { setPrefs(prefs); }
                      }} />
                    <i aria-hidden="true" />
                  </span>
                </label>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

/** One-time elegant prompt after login. Dismissal (or enabling) is
    remembered; it never nags twice and never shows on the TV screen. */
export function PushPromptBanner({ user }) {
  const { pathname } = useLocation();
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!user || pathname === '/tv' || pathname === '/profile' || pathname === '/admin') return undefined;
    let asked = false;
    try { asked = localStorage.getItem('stb_push_asked') === '1'; } catch { /* ignore */ }
    if (asked || !pushSupported() || Notification.permission !== 'default') return undefined;
    if (isIosDevice() && !isStandaloneApp()) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      getPushState().then((s) => {
        if (!cancelled && s.configured && !s.subscribed && s.permission === 'default') setShow(true);
      }).catch(() => {});
    }, 2500);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [user?.id, pathname]); // eslint-disable-line

  if (!show) return null;
  const dismiss = () => {
    try { localStorage.setItem('stb_push_asked', '1'); } catch { /* ignore */ }
    setShow(false);
  };
  const enable = async () => {
    setBusy(true); setError('');
    try {
      await enablePush();
      dismiss();
    } catch (err) {
      setError(err.message || 'Could not enable notifications.');
      setBusy(false);
    }
  };
  return (
    <div className="push-prompt" role="dialog" aria-label="Enable notifications">
      <span className="logo-mark"><Icon d={I.bell} size={17} /></span>
      <span className="push-prompt-copy">
        <strong>Never miss a show</strong>
        <small>{error || 'Get a nudge for new uploads and reminders, even when SetupBox is closed.'}</small>
      </span>
      <span className="push-prompt-actions">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={enable}>
          {busy ? 'Enabling…' : 'Enable'}
        </button>
        <Link className="btn btn-glass btn-sm" to="/profile" onClick={dismiss}>Options</Link>
        <button type="button" className="icon-btn" aria-label="Dismiss notifications prompt" onClick={dismiss}>
          <Icon d={I.x} size={15} />
        </button>
      </span>
    </div>
  );
}
