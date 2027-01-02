import { IdCardPrint, PackagesAdmin } from './Finance.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { confirmDialog, promptDialog } from './confirmDialog.jsx';
import { Link } from 'react-router-dom';
import { api, API_BASE, getToken } from './api.js';
import { fileToDataUrl } from './upload.js';
import {
  loadFaceApi, startCamera, stopCamera, captureDescriptor, captureSamples,
  DEMO_FACE_DESCRIPTOR,
} from './face.js';

/** v9 admin sections (white theme, adm-* classes). */
export const fmtDT = (iso) => (iso && !Number.isNaN(new Date(iso).getTime()) ? new Date(iso).toLocaleString('en-GB', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
}) : '—');
export const fmtD = (iso) => (iso && !Number.isNaN(new Date(iso).getTime()) ? new Date(iso).toLocaleDateString('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric',
}) : '—');
export const fmtH = (sec) => `${Math.floor((sec || 0) / 3600)}h ${Math.round(((sec || 0) % 3600) / 60)}m`;
export const money = (n, cur = 'GBP') => `${cur === 'GBP' ? '£' : `${cur} `}${Number(n || 0).toFixed(2)}`;

export function useLoad(path, setError, deps = []) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(() => {
    setLoading(true);
    return api(path).then(setData).catch(setError).finally(() => setLoading(false));
  }, [path]); // eslint-disable-line
  useEffect(() => { reload(); }, [reload, ...deps]); // eslint-disable-line
  return { data, loading, reload, setData };
}

export function Toggle({ checked, onChange, label, hint }) {
  return (
    <label className="adm-perm-row">
      <span>{label}{hint && <small>{hint}</small>}</span>
      <span className="adm-switch">
        <input type="checkbox" checked={!!checked} aria-label={label}
          onChange={(e) => onChange(e.target.checked)} /><i />
      </span>
    </label>
  );
}

const readFileAsDataUrl = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = reject;
  reader.readAsDataURL(file);
});

/**
 * Attachment picker: LINK or UPLOAD FROM DEVICE (image/GIF/video,
 * optionally documents). Value = [{url, name}].
 */
export function AttachmentField({ value = [], onChange, label = 'Proof (image / video)', documents = false, single = false }) {
  const [link, setLink] = useState('');
  const [err, setErr] = useState('');
  const accept = documents
    ? 'image/*,video/mp4,video/webm,.pdf,.txt,.csv,.doc,.docx,.xls,.xlsx'
    : 'image/*,video/mp4,video/webm';
  const add = (att) => onChange(single ? [att] : [...value, att].slice(0, 5));
  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    // v10.2 quota-saver caps (server enforces the same): images/GIF 1MB
    // after browser compression, video/documents 2MB. Links unlimited.
    const isImage = file.type.startsWith('image/') && file.type !== 'image/gif';
    const cap = isImage || file.type === 'image/gif' ? 1024 * 1024 : 2 * 1024 * 1024;
    if (!isImage && file.size > cap) {
      setErr(`"${file.name}" is ${(file.size / 1048576).toFixed(1)}MB — max ${(cap / 1048576).toFixed(0)}MB upload in database-saver mode. Use a link for bigger files.`);
      return;
    }
    setErr('');
    try {
      const { url, bytes } = await fileToDataUrl(file, { maxDim: 1600, targetKb: 700 });
      if (bytes > cap) {
        setErr(`"${file.name}" is still ${(bytes / 1048576).toFixed(1)}MB after compression — max ${(cap / 1048576).toFixed(0)}MB. Use a link for bigger files.`);
        return;
      }
      add({ url, name: file.name });
    } catch { setErr('That file could not be read — try another.'); }
  };
  return (
    <div className="adm-attach">
      <span className="adm-attach-label">{label}</span>
      <div className="adm-attach-row">
        <label className="adm-btn adm-btn--sm">
          Upload from device
          <input type="file" accept={accept} hidden onChange={onFile} />
        </label>
        <input className="adm-input" placeholder="…or paste a link (https://…)"
          value={link} onChange={(e) => setLink(e.target.value)} aria-label={`${label} link`} />
        <button type="button" className="adm-btn adm-btn--sm" disabled={!link.trim()}
          onClick={() => { add({ url: link.trim(), name: '' }); setLink(''); }}>
          Add link
        </button>
      </div>
      {err && <p className="adm-banner adm-banner--error">{err}</p>}
      {value.length > 0 && (
        <div className="adm-attach-list">
          {value.map((a, i) => (
            <span key={i} className="adm-attach-chip">
              <AttachmentPreview att={a} small />
              <span>{a.name || a.kind || 'attachment'}</span>
              <button type="button" aria-label="Remove attachment"
                onClick={() => onChange(value.filter((_, j) => j !== i))}>×</button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function AttachmentPreview({ att, small = false }) {
  if (!att?.url) return null;
  const kind = att.kind || (/\.(mp4|webm|mov)(\?|$)/i.test(att.url) || att.url.startsWith('data:video') ? 'video' : 'image');
  if (kind === 'video') {
    return <video className={small ? 'adm-attach-thumb' : 'adm-attach-media'} src={att.url} controls={!small} muted playsInline preload="metadata" />;
  }
  if (kind === 'image' || kind === 'gif') {
    return <img className={small ? 'adm-attach-thumb' : 'adm-attach-media'} src={att.url} alt={att.name || 'attachment'} loading="lazy" />;
  }
  return <a href={att.url} target="_blank" rel="noreferrer">{att.name || 'Open attachment'}</a>;
}

export function AttachmentList({ attachments }) {
  if (!attachments?.length) return null;
  return (
    <span className="adm-attach-gallery">
      {attachments.map((a, i) => <AttachmentPreview key={i} att={a} />)}
    </span>
  );
}

/* ================= face clock gate + modal (E) ================= */
/**
 * Face scan panel. Modes: enrol (register/update, 3 samples),
 * clock-in, clock-out (1 sample, server verifies the match).
 */
export function FaceScan({ mode, demoFace, onDone, setError }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [status, setStatus] = useState('Starting camera…');
  const [busy, setBusy] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setStatus('Loading face recognition…');
        await loadFaceApi();
        if (cancelled) return;
        setStatus('Starting camera…');
        streamRef.current = await startCamera(videoRef.current);
        if (!cancelled) {
          setCameraReady(true);
          setStatus(mode === 'enrol'
            ? 'Look at the camera, then tap Register face (3 quick samples).'
            : 'Look at the camera, then tap to scan.');
        }
      } catch (e) {
        if (!cancelled) setStatus(e.message);
      }
    })();
    return () => { cancelled = true; stopCamera(streamRef.current); };
  }, [mode]);

  const scan = async () => {
    setBusy(true); setError?.(null);
    try {
      if (mode === 'enrol') {
        const descriptors = await captureSamples(videoRef.current, 3,
          (i, n) => setStatus(`Capturing sample ${i} of ${n}… keep looking at the camera.`));
        const d = await api('/api/admin/v9/face/enrol', { method: 'POST', body: { descriptors } });
        onDone(d);
      } else {
        setStatus('Scanning face…');
        const faceDescriptor = await captureDescriptor(videoRef.current);
        const d = await api(`/api/admin/attendance/${mode}`, {
          method: 'POST', body: { faceDescriptor },
        });
        onDone(d);
      }
    } catch (e) {
      setStatus(e.message);
      setError?.(e);
    } finally { setBusy(false); }
  };

  const demoScan = async () => {
    setBusy(true); setError?.(null);
    try {
      if (mode === 'enrol') {
        const d = await api('/api/admin/v9/face/enrol', {
          method: 'POST', body: { descriptors: [DEMO_FACE_DESCRIPTOR] },
        });
        onDone(d);
      } else {
        const d = await api(`/api/admin/attendance/${mode}`, {
          method: 'POST', body: { faceDescriptor: DEMO_FACE_DESCRIPTOR },
        });
        onDone(d);
      }
    } catch (e) { setStatus(e.message); setError?.(e); } finally { setBusy(false); }
  };

  return (
    <div className="adm-face">
      <div className="adm-face-video">
        <video ref={videoRef} autoPlay muted playsInline aria-label="Camera preview" />
        <span className="adm-face-ring" aria-hidden="true" />
      </div>
      <p className="adm-muted adm-small" role="status">{status}</p>
      <div className="adm-toolbar">
        <button type="button" className="adm-btn adm-btn--primary" disabled={!cameraReady || busy} onClick={scan}>
          {busy ? 'Scanning…' : mode === 'enrol' ? 'Register face'
            : mode === 'clock-in' ? 'Scan face & clock in' : 'Scan face & clock out'}
        </button>
        {demoFace && (
          <button type="button" className="adm-btn" disabled={busy} onClick={demoScan}>
            Demo mode: use seeded demo face
          </button>
        )}
      </div>
      <p className="adm-muted adm-small">
        Only your face descriptor (numbers) is stored — never a photo.
        Camera blocked? Allow camera access in browser site settings,
        or ask the admin for a one-time bypass.
      </p>
    </div>
  );
}

/** Full-screen gate: employees must clock in before staff access. */
export function ClockGate({ me, onClockedIn }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [enrolling, setEnrolling] = useState(false);
  const load = useCallback(() => {
    api('/api/admin/v9/clock-status').then(setStatus).catch(setError);
  }, []);
  useEffect(load, [load]);

  if (!status) return <div className="adm"><main className="adm-main"><div className="adm-skel" /></main></div>;
  const needsEnrol = status.faceClockRequired && !status.faceEnrolled;
  return (
    <div className="adm">
      <main className="adm-auth">
        <section className="adm-auth-card adm-gate-card">
          <p className="adm-eyebrow">Staff clock-in</p>
          <h1>{needsEnrol && !enrolling ? 'Register your face' : 'Clock in to continue'}</h1>
          <p>
            Hi {me.user.name || me.user.email} — the staff area opens after you clock in
            {status.faceClockRequired ? ' with a face scan' : ''}.
            {status.staleClosed?.length > 0
              && ' Your previous forgotten clock-out was auto-closed and flagged for admin review.'}
          </p>
          {error && <p className="adm-banner adm-banner--error" role="alert">{error.message}</p>}
          {notice && <p className="adm-banner adm-banner--ok" role="status">{notice}</p>}
          {needsEnrol || enrolling ? (
            <FaceScan mode="enrol" demoFace={status.demoFace} setError={setError}
              onDone={(d) => {
                setNotice(d.message); setEnrolling(false); setError(null); load();
              }} />
          ) : status.faceClockRequired ? (
            <FaceScan mode="clock-in" demoFace={status.demoFace} setError={setError}
              onDone={() => onClockedIn()} />
          ) : (
            <button type="button" className="adm-btn adm-btn--primary" style={{ width: '100%' }}
              onClick={async () => {
                try {
                  await api('/api/admin/attendance/clock-in', { method: 'POST', body: {} });
                  onClockedIn();
                } catch (e) { setError(e); }
              }}>
              Clock in
            </button>
          )}
          {status.bypassAvailable && (
            <button type="button" className="adm-btn" style={{ width: '100%', marginTop: 10 }}
              onClick={async () => {
                try {
                  await api('/api/admin/v9/clock/bypass-use', { method: 'POST', body: {} });
                  onClockedIn();
                } catch (e) { setError(e); }
              }}>
              Use one-time admin bypass{status.bypassExpiresAt ? ` (expires ${new Date(status.bypassExpiresAt).toLocaleString('en-GB')})` : ''}
            </button>
          )}
          <p className="adm-muted adm-small" style={{ marginTop: 14 }}>
            No camera or face not matching? Ask the admin for a one-time
            bypass or a face reset. <Link to="/">Back to Telnexa</Link>
          </p>
        </section>
      </main>
    </div>
  );
}

/** Clock in/out button with face scan (sidebar + attendance tab). */
export function FaceClockButton({ setError, setNotice, onChange }) {
  const [status, setStatus] = useState(null);
  const [open, setOpen] = useState(false);
  const load = useCallback(() => {
    api('/api/admin/v9/clock-status').then(setStatus).catch(() => setStatus(null));
  }, []);
  useEffect(load, [load]);
  if (!status) return null;
  const clockedIn = status.clockedIn;
  const act = async () => {
    if (!status.faceClockRequired || status.isSuperAdmin) {
      try {
        await api(`/api/admin/attendance/${clockedIn ? 'clock-out' : 'clock-in'}`,
          { method: 'POST', body: {} });
        setNotice(clockedIn ? 'Clocked out.' : 'Clocked in.');
        load(); onChange?.();
      } catch (e) { setError(e); }
      return;
    }
    setOpen(true);
  };
  return (
    <>
      <button type="button" className="adm-btn adm-clock" onClick={act}>
        {clockedIn
          ? `Clock out · ${fmtH(status.openRecord?.workedSeconds)}`
          : 'Clock in (face scan)'}
      </button>
      {open && (
        <div className="adm-modal-backdrop" role="dialog" aria-modal="true"
          aria-label={clockedIn ? 'Face scan to clock out' : 'Face scan to clock in'}>
          <section className="adm-modal">
            <h3>{clockedIn ? 'Face scan to clock out' : 'Face scan to clock in'}</h3>
            <FaceScan mode={clockedIn ? 'clock-out' : 'clock-in'}
              demoFace={status.demoFace} setError={setError}
              onDone={() => {
                setOpen(false);
                setNotice(clockedIn ? 'Clocked out.' : 'Clocked in.');
                load(); onChange?.();
              }} />
            <button type="button" className="adm-btn" onClick={() => setOpen(false)}>Cancel</button>
          </section>
        </div>
      )}
    </>
  );
}

/* ================= billing + promo (5, 6) ================= */
export function BillingTab({ setError, setNotice, can }) {
  const { data, reload } = useLoad('/api/admin/v9/billing', setError);
  const [form, setForm] = useState({ userId: '', days: 30, reason: '' });
  if (!data) return <div className="adm-skel" />;
  const act = async (path, body, msg) => {
    try {
      const d = await api(path, { method: 'POST', body });
      setNotice(d.message || msg); reload();
    } catch (e) {
      if (e.data?.approvalRequired) setNotice(e.data.message);
      else setError(e);
    }
  };
  return (
    <>
      <section className="adm-stats">
        <article className="adm-stat"><strong>{data.premiumActive}</strong><span>Premium users active</span></article>
        <article className="adm-stat"><strong>{data.priceLabel}</strong><span>Premium price</span></article>
        <article className="adm-stat">
          <strong>{data.stripeConfigured ? 'Connected' : 'Not set up'}</strong>
          <span>Stripe {data.stripeConfigured ? 'checkout live' : '— set the Stripe secret key + the Stripe price ID on Render'}</span>
        </article>
      </section>
      {can('billing.manage') && (
        <section className="adm-card"><h3>Grant / revoke premium</h3>
          <div className="adm-form-grid">
            <label className="adm-field">User
              <select value={form.userId} onChange={(e) => setForm({ ...form, userId: e.target.value })}>
                <option value="">Choose user…</option>
                {data.users.map((u) => <option key={u.id} value={u.id}>{u.name || u.email} ({u.email})</option>)}
              </select></label>
            <label className="adm-field">Days
              <input type="number" min="1" max="366" value={form.days}
                onChange={(e) => setForm({ ...form, days: Number(e.target.value) })} /></label>
            <label className="adm-field">Reason
              <input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
          </div>
          <div className="adm-toolbar">
            <button type="button" className="adm-btn adm-btn--primary" disabled={!form.userId}
              onClick={() => act('/api/admin/v9/billing/grant', form, 'Premium granted.')}>
              Grant premium
            </button>
            <button type="button" className="adm-btn adm-btn--danger" disabled={!form.userId}
              onClick={() => act('/api/admin/v9/billing/revoke', { userId: form.userId }, 'Premium revoked.')}>
              Revoke premium
            </button>
          </div>
          <p className="adm-muted adm-small">Employee grants need super-admin approval (Approvals tab).</p>
        </section>
      )}
      <PackagesAdmin />
      <section className="adm-card"><h3>Premium users</h3>
        {data.premiumUsers.length === 0 && <p className="adm-muted">No premium users yet. Grant premium above or create a promo code.</p>}
        <div className="adm-table-wrap"><table className="adm-table">
          <thead><tr><th>User</th><th>Status</th><th>Until</th><th>Source</th></tr></thead>
          <tbody>{data.premiumUsers.map(({ user, premium }) => (
            <tr key={user.id}><td><strong>{user.name || user.email}</strong><small className="adm-muted"> {user.email}</small></td>
              <td><span className={`adm-badge ${premium.active ? 'adm-badge--ok' : 'adm-badge--bad'}`}>{premium.active ? `Premium · ${premium.daysLeft}d left` : 'Expired'}</span></td>
              <td>{fmtD(premium.until)}</td><td>{premium.source || '—'}</td></tr>
          ))}</tbody>
        </table></div>
      </section>
      <section className="adm-card"><h3>Invoices</h3>
        {data.invoices.length === 0 && <p className="adm-muted">No invoices yet.</p>}
        <ul className="adm-mini">{data.invoices.map((i) => (
          <li key={i.id}><span className="grow"><strong>{i.userEmail}</strong>
            <small>{i.plan} · {i.days} days · {i.source} · until {fmtD(i.until)}</small></span>
            <span>{i.amountLabel}</span><span className="adm-badge adm-badge--ok">{i.status}</span></li>
        ))}</ul>
      </section>
    </>
  );
}

export function PromoTab({ setError, setNotice }) {
  const { data, reload } = useLoad('/api/admin/v9/promos', setError);
  const empty = { code: '', kind: 'premium_days', value: 30, campaign: '', maxUses: 0, expiresAt: '', enabled: true };
  const [form, setForm] = useState(empty);
  if (!data) return <div className="adm-skel" />;
  const save = async () => {
    try {
      const d = await api('/api/admin/v9/promos', {
        method: 'POST',
        body: { ...form, expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : null },
      });
      setNotice(d.message || `Promo code ${form.code.toUpperCase()} created.`);
      setForm(empty); reload();
    } catch (e) {
      if (e.data?.approvalRequired) setNotice(e.data.message);
      else setError(e);
    }
  };
  return (
    <>
      <section className="adm-card"><h3>New promo code</h3>
        <div className="adm-form-grid">
          <label className="adm-field">Code
            <input value={form.code} placeholder="WELCOME30"
              onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} /></label>
          <label className="adm-field">Type
            <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
              <option value="premium_days">Free premium days</option>
              <option value="percent_off">% off at checkout</option>
              <option value="ad_free_days">Ad-free days (no Premium)</option>
            </select></label>
          <label className="adm-field">{form.kind === 'percent_off' ? 'Percent off' : form.kind === 'ad_free_days' ? 'Ad-free days' : 'Premium days'}
            <input type="number" min="1" value={form.value}
              onChange={(e) => setForm({ ...form, value: Number(e.target.value) })} /></label>
          <label className="adm-field">Campaign
            <input value={form.campaign} placeholder="Launch"
              onChange={(e) => setForm({ ...form, campaign: e.target.value })} /></label>
          <label className="adm-field">Max uses (0 = unlimited)
            <input type="number" min="0" value={form.maxUses}
              onChange={(e) => setForm({ ...form, maxUses: Number(e.target.value) })} /></label>
          <label className="adm-field">Expires
            <input type="datetime-local" value={form.expiresAt}
              onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} /></label>
        </div>
        <button type="button" className="adm-btn adm-btn--primary" onClick={save}>Create code</button>
        <p className="adm-muted adm-small">Users redeem in Profile → Premium. Each user can use a code once. Ad-free codes (e.g. ADFREE3 = 3 days) turn ads off only — they do not give Premium, premium channels or background play.</p>
      </section>
      <section className="adm-card"><h3>Codes & campaign usage</h3>
        {data.promos.length === 0 && <p className="adm-muted">No promo codes yet.</p>}
        <div className="adm-table-wrap"><table className="adm-table">
          <thead><tr><th>Code</th><th>Offer</th><th>Campaign</th><th>Uses</th><th>Expires</th><th>On</th><th /></tr></thead>
          <tbody>{data.promos.map((p) => (
            <tr key={p.id}><td><strong>{p.code}</strong></td>
              <td>{p.kind === 'percent_off' ? `${p.value}% off` : p.kind === 'ad_free_days' ? `${p.value} ad-free days (no Premium)` : `${p.value} premium days`}</td>
              <td>{p.campaign || '—'}</td>
              <td>{p.stats.uses}{p.maxUses ? ` / ${p.maxUses}` : ''}</td>
              <td>{p.expiresAt ? fmtD(p.expiresAt) : 'Never'}</td>
              <td><Toggle label="" checked={p.enabled !== false} onChange={async (on) => {
                await api(`/api/admin/v9/promos/${p.id}`, { method: 'PATCH', body: { enabled: on } }).catch(setError);
                reload();
              }} /></td>
              <td><button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={async () => {
                await api(`/api/admin/v9/promos/${p.id}`, { method: 'DELETE' }).catch(setError); reload();
              }}>Delete</button></td></tr>
          ))}</tbody>
        </table></div>
      </section>
    </>
  );
}

/* ================= employee profile + ID card (15) ================= */
export function IdCard({ user, profile }) {
  return (
    <div className="adm-idcard">
      <div className="adm-idcard-head">
        <strong>Telnexa</strong><span>STAFF ID</span>
      </div>
      <div className="adm-idcard-body">
        {profile?.photoUrl
          ? <img src={profile.photoUrl} alt="" />
          : <span className="adm-idcard-initial">{(user.name || user.email || '?').slice(0, 1).toUpperCase()}</span>}
        <div>
          <strong>{user.name || user.email}</strong>
          <small>{profile?.jobTitle || user.role}</small>
          <small>{profile?.department || '—'} · {profile?.employeeCode || '—'}</small>
          <small>Joined {profile?.joiningDate ? fmtD(profile.joiningDate) : '—'}</small>
          <small>{user.email}</small>
        </div>
      </div>
    </div>
  );
}

export function MyProfileTab({ setError, setNotice, me }) {
  const { data, reload } = useLoad('/api/admin/v9/my-profile', setError);
  const [form, setForm] = useState(null);
  const [showFace, setShowFace] = useState(false);
  useEffect(() => { if (data) setForm({ ...data.profile }); }, [data]);
  if (!data || !form) return <div className="adm-skel" />;
  const canManage = me.isSuperAdmin || (me.permissions || []).includes('staffprofile.manage');
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const save = async () => {
    try {
      await api(`/api/admin/v9/staff-profiles/${me.user.id}`, {
        method: 'PATCH', body: { profile: form },
      });
      setNotice('Employee profile saved.'); reload();
    } catch (e) { setError(e); }
  };
  const field = (label, key, props = {}) => (
    <label className="adm-field" key={key}>{label}
      <input value={form[key] || ''} disabled={props.disabled}
        onChange={(e) => set(key, e.target.value)} {...props} /></label>
  );
  return (
    <>
      <section className="adm-two">
        <div className="adm-card"><h3>My ID card</h3>
          <IdCard user={data.user} profile={form} />
          <div className="adm-toolbar" style={{ marginTop: 12 }}>
            <IdCardPrint userId={me.user.id} />
            <span className={`adm-badge ${data.faceEnrolled ? 'adm-badge--ok' : 'adm-badge--bad'}`}>
              Face {data.faceEnrolled ? 'registered' : 'not registered'}
            </span>
          </div>
        </div>
        <div className="adm-card"><h3>Face for clock in/out</h3>
          <p className="adm-muted adm-small">
            Register or update your face here. Only the face descriptor is
            stored — never a photo. Updating your face notifies the admin.
          </p>
          {!showFace
            ? <button type="button" className="adm-btn adm-btn--primary" onClick={() => setShowFace(true)}>
                {data.faceEnrolled ? 'Update my face' : 'Register my face'}
              </button>
            : <FaceScan mode="enrol" setError={setError}
                onDone={(d) => { setNotice(d.message); setShowFace(false); reload(); }} />}
        </div>
      </section>
      <section className="adm-card"><h3>Employee profile</h3>
        <AttachmentField single documents={false} label="Photo (upload or link)"
          value={form.photoUrl ? [{ url: form.photoUrl, name: 'photo' }] : []}
          onChange={(list) => set('photoUrl', list[0]?.url || '')} />
        <div className="adm-form-grid">
          {field('Department', 'department', { disabled: !canManage })}
          {field('Job title', 'jobTitle', { disabled: !canManage })}
          {field('Employee code', 'employeeCode', { disabled: !canManage })}
          <label className="adm-field">Manager
            <select value={form.managerId || ''} disabled={!canManage}
              onChange={(e) => set('managerId', e.target.value || null)}>
              <option value="">No manager</option>
              {data.managers.filter((m) => m.id !== me.user.id)
                .map((m) => <option key={m.id} value={m.id}>{m.name || m.email}</option>)}
            </select></label>
          {field('Joining date', 'joiningDate', { type: 'date', disabled: !canManage })}
          {field('Phone', 'phone')}
          {field('Address', 'address')}
          {canManage && field('Hourly rate', 'hourlyRate', { type: 'number', min: 0, step: '0.01' })}
        </div>
        <h4>Emergency contact</h4>
        <div className="adm-form-grid">
          {['name', 'phone', 'relation'].map((k) => (
            <label className="adm-field" key={k}>{k[0].toUpperCase() + k.slice(1)}
              <input value={form.emergencyContact?.[k] || ''}
                onChange={(e) => set('emergencyContact', { ...(form.emergencyContact || {}), [k]: e.target.value })} />
            </label>
          ))}
        </div>
        <button type="button" className="adm-btn adm-btn--primary" onClick={save}>Save profile</button>
        {!canManage && <p className="adm-muted adm-small">Department, manager, joining date and rate are set by admin.</p>}
      </section>
    </>
  );
}

export function StaffProfilesTab({ setError, setNotice, can }) {
  const { data, reload } = useLoad('/api/admin/v9/staff-profiles', setError);
  const [editing, setEditing] = useState(null);
  if (!data) return <div className="adm-skel" />;
  const save = async () => {
    try {
      await api(`/api/admin/v9/staff-profiles/${editing.user.id}`, {
        method: 'PATCH', body: { profile: editing.profile },
      });
      setNotice('Profile saved.'); setEditing(null); reload();
    } catch (e) { setError(e); }
  };
  return (
    <>
      <section className="adm-card"><h3>Employee profiles & ID cards</h3>
        <div className="adm-idgrid">
          {data.profiles.map(({ user, profile, faceEnrolled }) => (
            <div key={user.id}>
              <IdCard user={user} profile={profile} />
              <div className="adm-toolbar" style={{ marginTop: 8 }}>
                <span className={`adm-badge ${faceEnrolled ? 'adm-badge--ok' : 'adm-badge--bad'}`}>
                  Face {faceEnrolled ? 'registered' : 'not registered'}
                </span>
                {can('staffprofile.manage') && (
                  <button type="button" className="adm-btn adm-btn--sm"
                    onClick={() => setEditing({ user, profile: { ...profile } })}>Edit</button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>
      {editing && (
        <section className="adm-card"><h3>Edit {editing.user.name || editing.user.email}</h3>
          <div className="adm-form-grid">
            {[['Department', 'department'], ['Job title', 'jobTitle'],
              ['Employee code', 'employeeCode'], ['Phone', 'phone']].map(([label, key]) => (
              <label className="adm-field" key={key}>{label}
                <input value={editing.profile[key] || ''}
                  onChange={(e) => setEditing({
                    ...editing, profile: { ...editing.profile, [key]: e.target.value },
                  })} /></label>
            ))}
            <label className="adm-field">Joining date
              <input type="date" value={editing.profile.joiningDate || ''}
                onChange={(e) => setEditing({
                  ...editing, profile: { ...editing.profile, joiningDate: e.target.value },
                })} /></label>
            <label className="adm-field">Hourly rate
              <input type="number" min="0" step="0.01" value={editing.profile.hourlyRate || ''}
                onChange={(e) => setEditing({
                  ...editing, profile: { ...editing.profile, hourlyRate: Number(e.target.value) },
                })} /></label>
          </div>
          <div className="adm-toolbar">
            <button type="button" className="adm-btn adm-btn--primary" onClick={save}>Save</button>
            <button type="button" className="adm-btn" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </section>
      )}
    </>
  );
}

/* ================= leave (16) ================= */
export function LeaveTab({ setError, setNotice }) {
  const { data, reload } = useLoad('/api/admin/v9/leave', setError);
  const [form, setForm] = useState({ type: 'annual', startDate: '', endDate: '', reason: '' });
  const [holiday, setHoliday] = useState({ date: '', name: '' });
  if (!data) return <div className="adm-skel" />;
  const decide = async (r, approve) => {
    const note = await promptDialog(approve ? 'Approval note (optional)' : 'Reason for rejecting') || '';
    try {
      await api(`/api/admin/v9/leave/${r.id}/decide`, { method: 'PATCH', body: { approve, note } });
      setNotice(approve ? 'Leave approved.' : 'Leave rejected.'); reload();
    } catch (e) { setError(e); }
  };
  return (
    <>
      <section className="adm-stats">
        {Object.entries(data.balances).map(([type, b]) => (
          <article className="adm-stat" key={type}>
            <strong>{b.remaining === null ? '∞' : b.remaining}</strong>
            <span>{type} days left ({b.used} used{b.pending ? `, ${b.pending} pending` : ''} of {b.allowance})</span>
          </article>
        ))}
      </section>
      {data.whoOff.length > 0 && (
        <p className="adm-banner">Off today: {data.whoOff.map((w) => `${w.userName} (${w.type}, back after ${fmtD(w.endDate)})`).join(', ')}</p>
      )}
      <section className="adm-card"><h3>Apply for leave</h3>
        <div className="adm-form-grid">
          <label className="adm-field">Type
            <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {data.types.map((t) => <option key={t}>{t}</option>)}
            </select></label>
          <label className="adm-field">Start
            <input type="date" value={form.startDate}
              onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></label>
          <label className="adm-field">End
            <input type="date" value={form.endDate}
              onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></label>
          <label className="adm-field">Reason
            <input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
        </div>
        <button type="button" className="adm-btn adm-btn--primary" onClick={async () => {
          try {
            await api('/api/admin/v9/leave', { method: 'POST', body: form });
            setNotice('Leave request sent for approval.');
            setForm({ type: 'annual', startDate: '', endDate: '', reason: '' }); reload();
          } catch (e) { setError(e); }
        }}>Request leave</button>
      </section>
      <section className="adm-card"><h3>{data.canManage ? 'Leave requests' : 'My leave requests'}</h3>
        {data.requests.length === 0 && <p className="adm-muted">No leave requests yet.</p>}
        <ul className="adm-mini">{data.requests.map((r) => (
          <li key={r.id}><span className="grow">
            <strong>{r.userName} · {r.type} · {r.days} day{r.days === 1 ? '' : 's'}</strong>
            <small>{fmtD(r.startDate)} → {fmtD(r.endDate)}{r.reason ? ` · ${r.reason}` : ''}
              {r.decisionNote ? ` · note: ${r.decisionNote}` : ''}</small></span>
            <span className={`adm-badge ${r.status === 'approved' ? 'adm-badge--ok' : r.status === 'rejected' ? 'adm-badge--bad' : 'adm-badge--accent'}`}>{r.status}</span>
            {r.status === 'pending' && data.canManage && (
              <>
                <button type="button" className="adm-btn adm-btn--sm adm-btn--primary" onClick={() => decide(r, true)}>Approve</button>
                <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={() => decide(r, false)}>Reject</button>
              </>
            )}
            {r.status === 'pending' && (
              <button type="button" className="adm-btn adm-btn--sm" onClick={async () => {
                await api(`/api/admin/v9/leave/${r.id}`, { method: 'DELETE' }).catch(setError); reload();
              }}>Cancel</button>
            )}
          </li>
        ))}</ul>
      </section>
      <section className="adm-card"><h3>Holiday calendar</h3>
        {data.holidays.length === 0 && <p className="adm-muted">No holidays added yet.</p>}
        <ul className="adm-mini">{data.holidays.map((h) => (
          <li key={h.id}><span className="grow"><strong>{h.name}</strong><small>{fmtD(h.date)}</small></span>
            {data.canManage && (
              <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={async () => {
                await api(`/api/admin/v9/holidays/${h.id}`, { method: 'DELETE' }).catch(setError); reload();
              }}>Delete</button>
            )}</li>
        ))}</ul>
        {data.canManage && (
          <div className="adm-form-grid">
            <label className="adm-field">Date
              <input type="date" value={holiday.date}
                onChange={(e) => setHoliday({ ...holiday, date: e.target.value })} /></label>
            <label className="adm-field">Name
              <input value={holiday.name} placeholder="Christmas Day"
                onChange={(e) => setHoliday({ ...holiday, name: e.target.value })} /></label>
            <button type="button" className="adm-btn" onClick={async () => {
              try {
                await api('/api/admin/v9/holidays', { method: 'POST', body: holiday });
                setHoliday({ date: '', name: '' }); reload();
              } catch (e) { setError(e); }
            }}>Add holiday</button>
          </div>
        )}
      </section>
    </>
  );
}

/* ================= rota (17) ================= */
export function RotaTab({ setError, setNotice, me }) {
  const [weekStart, setWeekStart] = useState('');
  const path = `/api/admin/v9/rota${weekStart ? `?weekStart=${weekStart}` : ''}`;
  const { data, reload } = useLoad(path, setError, [weekStart]);
  const [form, setForm] = useState({ userId: '', date: '', start: '09:00', end: '17:00', role: '' });
  const [swapTo, setSwapTo] = useState({});
  if (!data) return <div className="adm-skel" />;
  const shiftWeek = (days) => {
    const d = new Date(`${data.weekStart}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    setWeekStart(d.toISOString().slice(0, 10));
  };
  return (
    <>
      <div className="adm-toolbar">
        <button type="button" className="adm-btn adm-btn--sm" onClick={() => shiftWeek(-7)}>← Prev week</button>
        <strong>Week of {fmtD(data.weekStart)}</strong>
        <button type="button" className="adm-btn adm-btn--sm" onClick={() => shiftWeek(7)}>Next week →</button>
      </div>
      {data.warnings.length > 0 && (
        <p className="adm-banner adm-banner--error">
          Understaffed: {data.warnings.map((w) => `${fmtD(w.date)} (${w.scheduled}/${w.minStaff})`).join(', ')}
        </p>
      )}
      <section className="adm-card"><h3>Weekly rota</h3>
        <div className="adm-rota">
          {data.dates.map((date) => (
            <div key={date} className="adm-rota-day">
              <h4>{new Date(`${date}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}</h4>
              {data.shifts.filter((s) => s.date === date).map((s) => (
                <div key={s.id} className="adm-rota-shift">
                  <strong>{s.userName}</strong>
                  <small>{s.start}–{s.end}{s.role ? ` · ${s.role}` : ''}</small>
                  {s.onLeave && <span className="adm-badge adm-badge--bad">on leave</span>}
                  {s.userId === me.user.id && (
                    <span className="adm-rota-swap">
                      <select aria-label="Swap with" value={swapTo[s.id] || ''}
                        onChange={(e) => setSwapTo({ ...swapTo, [s.id]: e.target.value })}>
                        <option value="">Swap with…</option>
                        {data.staff.filter((u) => u.id !== me.user.id)
                          .map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
                      </select>
                      <button type="button" className="adm-btn adm-btn--sm" disabled={!swapTo[s.id]}
                        onClick={async () => {
                          try {
                            await api('/api/admin/v9/rota/swaps', {
                              method: 'POST', body: { shiftId: s.id, toUserId: swapTo[s.id] },
                            });
                            setNotice('Swap requested — admin approval needed.'); reload();
                          } catch (e) { setError(e); }
                        }}>Request swap</button>
                    </span>
                  )}
                  {data.canManage && (
                    <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={async () => {
                      await api(`/api/admin/v9/rota/${s.id}`, { method: 'DELETE' }).catch(setError); reload();
                    }}>Remove</button>
                  )}
                </div>
              ))}
              {data.shifts.filter((s) => s.date === date).length === 0
                && <p className="adm-muted adm-small">No shifts</p>}
            </div>
          ))}
        </div>
      </section>
      {data.canManage && (
        <section className="adm-card"><h3>Assign shift</h3>
          <div className="adm-form-grid">
            <label className="adm-field">Employee
              <select value={form.userId} onChange={(e) => setForm({ ...form, userId: e.target.value })}>
                <option value="">Choose…</option>
                {data.staff.map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
              </select></label>
            <label className="adm-field">Date
              <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></label>
            <label className="adm-field">Start
              <input type="time" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} /></label>
            <label className="adm-field">End
              <input type="time" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} /></label>
            <label className="adm-field">Role
              <input value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} /></label>
          </div>
          <button type="button" className="adm-btn adm-btn--primary" onClick={async () => {
            try {
              await api('/api/admin/v9/rota', { method: 'POST', body: form });
              setNotice('Shift assigned.'); reload();
            } catch (e) { setError(e); }
          }}>Assign shift</button>
        </section>
      )}
      <section className="adm-card"><h3>Swap requests</h3>
        {data.swaps.length === 0 && <p className="adm-muted">No swap requests.</p>}
        <ul className="adm-mini">{data.swaps.map((s) => (
          <li key={s.id}><span className="grow">
            <strong>{s.fromName} → {s.toName}</strong>
            <small>{fmtD(s.date)} {s.start}–{s.end}{s.reason ? ` · ${s.reason}` : ''}</small></span>
            <span className={`adm-badge ${s.status === 'approved' ? 'adm-badge--ok' : s.status === 'rejected' ? 'adm-badge--bad' : 'adm-badge--accent'}`}>{s.status}</span>
            {s.status === 'pending' && (data.canManage || s.toUserId === me.user.id) && (
              <>
                {data.canManage && (
                  <button type="button" className="adm-btn adm-btn--sm adm-btn--primary" onClick={async () => {
                    try {
                      await api(`/api/admin/v9/rota/swaps/${s.id}/decide`, { method: 'PATCH', body: { approve: true } });
                      setNotice('Swap approved.'); reload();
                    } catch (e) { setError(e); }
                  }}>Approve</button>
                )}
                <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={async () => {
                  await api(`/api/admin/v9/rota/swaps/${s.id}/decide`, { method: 'PATCH', body: { approve: false } }).catch(setError);
                  reload();
                }}>Decline</button>
              </>
            )}
          </li>
        ))}</ul>
      </section>
    </>
  );
}

/* ================= payroll (18) ================= */
export function PayrollTab({ setError, setNotice, can }) {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const mine = useLoad(`/api/admin/v9/payroll/me?month=${month}`, setError, [month]);
  const all = can('payroll.view') || can('payroll.manage');
  const team = useLoad(all ? `/api/admin/v9/payroll?month=${month}` : '/api/admin/v9/payroll/me', setError, [month, all]);
  const [rates, setRates] = useState({});
  const exportCsv = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/admin/v9/payroll/export?month=${month}`, {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      const text = await res.text();
      if (!res.ok) {
        const d = JSON.parse(text || '{}');
        if (d.approvalRequired) { setNotice(d.message); return; }
        throw new Error(d.error || `Export failed (${res.status})`);
      }
      const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url; a.download = `telnexa-payroll-${month}.csv`; a.click();
      URL.revokeObjectURL(url);
    } catch (e) { setError(e); }
  };
  const slip = mine.data?.payslip;
  return (
    <>
      <div className="adm-toolbar">
        <label className="adm-field" style={{ minWidth: 180 }}>Month
          <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        <span className="grow" />
        {all && <button type="button" className="adm-btn" onClick={exportCsv}>Export CSV</button>}
        <button type="button" className="adm-btn" onClick={() => window.print()}>Print payslip (PDF)</button>
      </div>
      {slip && (
        <section className="adm-card adm-payslip"><h3>My payslip — {month}</h3>
          <div className="adm-table-wrap"><table className="adm-table">
            <tbody>
              <tr><td>Days worked</td><td>{slip.daysWorked}</td></tr>
              <tr><td>Regular hours ({money(slip.hourlyRate, slip.currency)}/h)</td>
                <td>{slip.regularHours}h · {money(slip.regularPay, slip.currency)}</td></tr>
              <tr><td>Overtime hours (1.5x)</td>
                <td>{slip.overtimeHours}h · {money(slip.overtimePay, slip.currency)}</td></tr>
              <tr><td><strong>Gross pay</strong></td>
                <td><strong>{money(slip.grossPay, slip.currency)}</strong></td></tr>
            </tbody>
          </table></div>
          <p className="adm-muted adm-small">{mine.data.overtimeRule}.
            {slip.needsReview > 0 && ` ${slip.needsReview} record(s) flagged needs-review — ask admin to check.`}</p>
        </section>
      )}
      {all && team.data?.rows && (
        <section className="adm-card"><h3>Team payroll — {month} (total {money(team.data.totals.grossPay)})</h3>
          <div className="adm-table-wrap"><table className="adm-table">
            <thead><tr><th>Employee</th><th>Days</th><th>Regular</th><th>Overtime</th><th>Rate</th><th>Gross</th>{can('payroll.manage') && <th>Set rate</th>}</tr></thead>
            <tbody>{team.data.rows.map((r) => (
              <tr key={r.userId}><td><strong>{r.name}</strong><small className="adm-muted"> {r.email}</small></td>
                <td>{r.daysWorked}</td><td>{r.regularHours}h</td><td>{r.overtimeHours}h</td>
                <td>{money(r.hourlyRate, r.currency)}/h</td><td><strong>{money(r.grossPay, r.currency)}</strong></td>
                {can('payroll.manage') && (
                  <td><span className="adm-inline-form">
                    <input type="number" min="0" step="0.01" style={{ width: 90 }}
                      value={rates[r.userId] ?? r.hourlyRate} aria-label={`Hourly rate for ${r.name}`}
                      onChange={(e) => setRates({ ...rates, [r.userId]: e.target.value })} />
                    <button type="button" className="adm-btn adm-btn--sm" onClick={async () => {
                      try {
                        await api(`/api/admin/v9/payroll/rate/${r.userId}`, {
                          method: 'PATCH', body: { hourlyRate: Number(rates[r.userId] ?? r.hourlyRate) },
                        });
                        setNotice(`Rate updated for ${r.name}.`); team.reload(); mine.reload();
                      } catch (e) { setError(e); }
                    }}>Save</button></span></td>
                )}</tr>
            ))}</tbody>
          </table></div>
        </section>
      )}
    </>
  );
}

/* ================= onboarding (19) ================= */
export function OnboardingTab({ setError, setNotice, me }) {
  const { data, reload } = useLoad('/api/admin/v9/onboarding', setError);
  const [assign, setAssign] = useState({ userId: '', templateId: '' });
  const [templateName, setTemplateName] = useState('');
  const [docs, setDocs] = useState({});
  if (!data) return <div className="adm-skel" />;
  const stepAct = async (record, step, done) => {
    try {
      await api(`/api/admin/v9/onboarding/records/${record.id}/step`, {
        method: 'PATCH',
        body: { stepId: step.id, done, document: docs[`${record.id}:${step.id}`]?.[0] },
      });
      reload();
    } catch (e) { setError(e); }
  };
  return (
    <>
      {data.canManage && (
        <section className="adm-card"><h3>Assign onboarding / templates</h3>
          <div className="adm-form-grid">
            <label className="adm-field">Employee
              <select value={assign.userId} onChange={(e) => setAssign({ ...assign, userId: e.target.value })}>
                <option value="">Choose…</option>
                {data.staff.map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
              </select></label>
            <label className="adm-field">Template
              <select value={assign.templateId} onChange={(e) => setAssign({ ...assign, templateId: e.target.value })}>
                <option value="">Default checklist</option>
                {data.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select></label>
            <label className="adm-field">New template name
              <input value={templateName} onChange={(e) => setTemplateName(e.target.value)}
                placeholder="e.g. Support hire" /></label>
          </div>
          <div className="adm-toolbar">
            <button type="button" className="adm-btn adm-btn--primary" disabled={!assign.userId}
              onClick={async () => {
                try {
                  await api('/api/admin/v9/onboarding/assign', { method: 'POST', body: assign });
                  setNotice('Onboarding assigned.'); reload();
                } catch (e) { setError(e); }
              }}>Assign checklist</button>
            <button type="button" className="adm-btn" disabled={!templateName.trim()}
              onClick={async () => {
                try {
                  await api('/api/admin/v9/onboarding/templates', {
                    method: 'POST', body: { name: templateName, steps: data.defaultSteps },
                  });
                  setTemplateName(''); setNotice('Template created.'); reload();
                } catch (e) { setError(e); }
              }}>Create template (default steps)</button>
          </div>
          {data.templates.length > 0 && (
            <ul className="adm-mini">{data.templates.map((t) => (
              <li key={t.id}><span className="grow"><strong>{t.name}</strong>
                <small>{t.steps.length} steps: {t.steps.map((s) => s.title).join(' · ')}</small></span>
                <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={async () => {
                  await api(`/api/admin/v9/onboarding/templates/${t.id}`, { method: 'DELETE' }).catch(setError);
                  reload();
                }}>Delete</button></li>
            ))}</ul>
          )}
        </section>
      )}
      {data.records.length === 0 && (
        <section className="adm-card"><p className="adm-muted" style={{ margin: 0 }}>
          No onboarding checklists yet.{data.canManage ? ' Assign one above.' : ''}
        </p></section>
      )}
      {data.records.map((record) => (
        <section className="adm-card" key={record.id}>
          <h3>{record.userName} · {record.templateName}
            <span className={`adm-badge ${record.progress.complete ? 'adm-badge--ok' : 'adm-badge--accent'}`} style={{ marginLeft: 8 }}>
              {record.progress.done}/{record.progress.total} · {record.progress.percent}%
            </span>
            {record.signedOffAt && <span className="adm-badge adm-badge--ok" style={{ marginLeft: 6 }}>signed off</span>}
          </h3>
          <span className="adm-perf-bar"><i style={{ width: `${record.progress.percent}%` }} /></span>
          <ul className="adm-mini">{record.steps.map((step) => (
            <li key={step.id}>
              <span className="grow">
                <strong style={step.done ? { textDecoration: 'line-through' } : undefined}>{step.title}</strong>
                <small>{step.kind}{step.linkUrl ? ` · ${step.linkUrl}` : ''}
                  {step.doneAt ? ` · done ${fmtDT(step.doneAt)}` : ''}</small>
                {step.document && <AttachmentList attachments={[step.document]} />}
                {!step.done && step.kind === 'document' && (
                  <AttachmentField single documents label="Upload document (image/PDF or link)"
                    value={docs[`${record.id}:${step.id}`] || []}
                    onChange={(list) => setDocs({ ...docs, [`${record.id}:${step.id}`]: list })} />
                )}
              </span>
              {step.kind !== 'signoff' && (
                <button type="button" className="adm-btn adm-btn--sm"
                  onClick={() => stepAct(record, step, !step.done)}>
                  {step.done ? 'Undo' : 'Mark done'}
                </button>
              )}
            </li>
          ))}</ul>
          {data.canManage && !record.signedOffAt && (
            <button type="button" className="adm-btn adm-btn--primary" onClick={async () => {
              try {
                await api(`/api/admin/v9/onboarding/records/${record.id}/signoff`, { method: 'POST', body: {} });
                setNotice('Onboarding signed off.'); reload();
              } catch (e) { setError(e); }
            }}>Manager sign-off</button>
          )}
        </section>
      ))}
    </>
  );
}

/* ================= knowledge base (20) ================= */
export function KbTab({ setError, setNotice, can }) {
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const path = `/api/admin/v9/kb?q=${encodeURIComponent(q)}&category=${encodeURIComponent(category)}`;
  const { data, reload } = useLoad(path, setError, [q, category]);
  const blank = { id: null, title: '', category: 'General', summary: '', tags: '', pinned: false, body: '' };
  const [form, setForm] = useState(blank);
  const [openId, setOpenId] = useState(null);
  if (!data) return <div className="adm-skel" />;
  const canEdit = can('kb.edit');
  const counts = data.categoryCounts || data.categories.map((c) => ({ category: c, count: null }));
  return (
    <>
      <div className="adm-toolbar kb-tools">
        <input className="adm-input" style={{ maxWidth: 340 }} placeholder="🔎 Search articles, tags…"
          value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search knowledge base" />
        <div className="kb-cats" role="group" aria-label="Categories">
          <button type="button" className={!category ? 'on' : ''} onClick={() => setCategory('')}>All</button>
          {counts.map(({ category: c, count }) => (
            <button key={c} type="button" className={category === c ? 'on' : ''}
              onClick={() => setCategory(c)}>{c}{count != null ? ` (${count})` : ''}</button>
          ))}
        </div>
      </div>
      {canEdit && (
        <section className="adm-card"><h3>{form.id ? '✏️ Edit article' : '📚 New knowledge-base article'}</h3>
          <div className="adm-form-grid">
            <label className="adm-field">Title
              <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
            <label className="adm-field">Category
              <input list="kb-categories" value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })} />
              <datalist id="kb-categories">{data.categories.map((c) => <option key={c} value={c} />)}</datalist></label>
            <label className="adm-field">Summary (one line)
              <input value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} /></label>
            <label className="adm-field">Tags (comma separated)
              <input value={form.tags} placeholder="channels, logo, daily"
                onChange={(e) => setForm({ ...form, tags: e.target.value })} /></label>
          </div>
          <label className="adm-field">Body
            <textarea rows="6" value={form.body}
              onChange={(e) => setForm({ ...form, body: e.target.value })} /></label>
          <label className="kb-pin"><input type="checkbox" checked={!!form.pinned}
            onChange={(e) => setForm({ ...form, pinned: e.target.checked })} /> 📌 Pin to top (staff visible)</label>
          <div className="adm-toolbar">
            <button type="button" className="adm-btn adm-btn--primary" onClick={async () => {
              try {
                if (form.id) await api(`/api/admin/v9/kb/${form.id}`, { method: 'PATCH', body: form });
                else await api('/api/admin/v9/kb', { method: 'POST', body: form });
                setForm(blank); setNotice('Article saved.'); reload();
              } catch (e) { setError(e); }
            }}>{form.id ? 'Save article' : 'Create article'}</button>
            {form.id && <button type="button" className="adm-btn" onClick={() => setForm(blank)}>Cancel</button>}
          </div>
        </section>
      )}
      <section className="adm-card"><h3>📚 Staff knowledge base</h3>
        {data.articles.length === 0 && <p className="adm-muted">No articles found. {canEdit ? 'Create the first one above.' : ''}</p>}
        <div className="kb-grid">{data.articles.map((a) => (
          <article key={a.id} className={`kb-card${a.pinned ? ' is-pinned' : ''}`}>
            <div className="kb-card-head"><strong>{a.pinned ? '📌 ' : ''}{a.title}</strong>
              <span className="kb-cat-badge">{a.category}</span></div>
            <small>Updated {fmtDT(a.updatedAt || a.createdAt)} · staff visible</small>
            {(a.summary || a.body) && <p>{openId === a.id ? a.body : (a.summary || `${String(a.body).slice(0, 140)}…`)}</p>}
            {!!(a.tags || []).length && <div className="kb-tags">{a.tags.map((t) => (
              <button key={t} type="button" onClick={() => setQ(t)}>#{t}</button>))}</div>}
            <div className="kb-actions">
              <button type="button" className="adm-btn adm-btn--sm"
                onClick={() => setOpenId(openId === a.id ? null : a.id)}>
                {openId === a.id ? 'Close' : 'Read'}
              </button>
              {canEdit && (<>
                <button type="button" className="adm-btn adm-btn--sm" onClick={() => setForm({
                  id: a.id, title: a.title, category: a.category, summary: a.summary || '',
                  tags: (a.tags || []).join(', '), pinned: !!a.pinned, body: a.body,
                })}>Edit</button>
                <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={async () => {
                  if (!await confirmDialog(`Delete "${a.title}"?`)) return;
                  await api(`/api/admin/v9/kb/${a.id}`, { method: 'DELETE' }).catch(setError); reload();
                }}>Delete</button>
              </>)}
            </div>
          </article>
        ))}</div>
      </section>
    </>
  );
}

/* ================= meetings (25) ================= */
export function MeetingsTab({ setError, setNotice }) {
  const { data, reload } = useLoad('/api/admin/v9/meetings', setError);
  const [form, setForm] = useState({
    id: null, title: '', startsAt: '', location: '', agenda: '', minutes: '',
    attendeeIds: [], actionItems: [],
  });
  const [action, setAction] = useState({ title: '', assigneeId: '', deadline: '' });
  if (!data) return <div className="adm-skel" />;
  const toggleAttendee = (id) => setForm((f) => ({
    ...f,
    attendeeIds: f.attendeeIds.includes(id)
      ? f.attendeeIds.filter((x) => x !== id) : [...f.attendeeIds, id],
  }));
  const save = async () => {
    try {
      const body = {
        ...form,
        startsAt: form.startsAt ? new Date(form.startsAt).toISOString() : '',
      };
      if (form.id) await api(`/api/admin/v9/meetings/${form.id}`, { method: 'PATCH', body });
      else await api('/api/admin/v9/meetings', { method: 'POST', body });
      setNotice('Meeting saved — action items became tasks.');
      setForm({
        id: null, title: '', startsAt: '', location: '', agenda: '', minutes: '',
        attendeeIds: [], actionItems: [],
      });
      reload();
    } catch (e) { setError(e); }
  };
  return (
    <>
      {data.canManage && (
        <section className="adm-card"><h3>{form.id ? 'Edit meeting / minutes' : 'Book a meeting'}</h3>
          <div className="adm-form-grid">
            <label className="adm-field">Title
              <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
            <label className="adm-field">Starts
              <input type="datetime-local" value={form.startsAt}
                onChange={(e) => setForm({ ...form, startsAt: e.target.value })} /></label>
            <label className="adm-field">Location / link
              <input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></label>
          </div>
          <label className="adm-field">Attendees</label>
          <div className="adm-chip-row">
            {data.staff.map((u) => (
              <button key={u.id} type="button"
                className={`adm-chip ${form.attendeeIds.includes(u.id) ? 'on' : ''}`}
                onClick={() => toggleAttendee(u.id)}>{u.name || u.email}</button>
            ))}
          </div>
          <label className="adm-field">Agenda
            <textarea rows="2" value={form.agenda}
              onChange={(e) => setForm({ ...form, agenda: e.target.value })} /></label>
          <label className="adm-field">Minutes
            <textarea rows="3" value={form.minutes}
              onChange={(e) => setForm({ ...form, minutes: e.target.value })} /></label>
          <h4>Action items (auto-create tasks)</h4>
          <ul className="adm-mini">{form.actionItems.map((a, i) => (
            <li key={i}><span className="grow"><strong>{a.title}</strong>
              <small>{data.staff.find((u) => u.id === a.assigneeId)?.email || 'unassigned'}
                {a.taskId ? ' · task created' : ''}</small></span>
              <button type="button" className="adm-btn adm-btn--sm"
                onClick={() => setForm({ ...form, actionItems: form.actionItems.filter((_, j) => j !== i) })}>
                Remove
              </button></li>
          ))}</ul>
          <div className="adm-form-grid">
            <label className="adm-field">Action
              <input value={action.title} onChange={(e) => setAction({ ...action, title: e.target.value })} /></label>
            <label className="adm-field">Assign to
              <select value={action.assigneeId}
                onChange={(e) => setAction({ ...action, assigneeId: e.target.value })}>
                <option value="">Choose…</option>
                {data.staff.map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
              </select></label>
            <label className="adm-field">Deadline
              <input type="date" value={action.deadline}
                onChange={(e) => setAction({ ...action, deadline: e.target.value })} /></label>
          </div>
          <div className="adm-toolbar">
            <button type="button" className="adm-btn" disabled={!action.title.trim()}
              onClick={() => {
                setForm({ ...form, actionItems: [...form.actionItems, { ...action }] });
                setAction({ title: '', assigneeId: '', deadline: '' });
              }}>Add action item</button>
            <button type="button" className="adm-btn adm-btn--primary" onClick={save}>
              {form.id ? 'Save meeting' : 'Book meeting'}
            </button>
            {form.id && <button type="button" className="adm-btn" onClick={() => setForm({
              id: null, title: '', startsAt: '', location: '', agenda: '', minutes: '',
              attendeeIds: [], actionItems: [],
            })}>Cancel edit</button>}
          </div>
        </section>
      )}
      <section className="adm-card"><h3>Meetings</h3>
        {data.meetings.length === 0 && <p className="adm-muted">No meetings booked.</p>}
        <ul className="adm-mini">{data.meetings.map((m) => (
          <li key={m.id}><span className="grow">
            <strong>{m.title}</strong>
            <small>{fmtDT(m.startsAt)}{m.location ? ` · ${m.location}` : ''}
              {` · ${m.attendeeNames.join(', ') || 'no attendees'}`}</small>
            {m.agenda && <small>Agenda: {m.agenda}</small>}
            {m.minutes && <small>Minutes: {m.minutes}</small>}
            {(m.actionItems || []).length > 0 && (
              <small>Actions: {m.actionItems.map((a) => a.title).join(' · ')}</small>
            )}
          </span>
            {data.canManage && (
              <>
                <button type="button" className="adm-btn adm-btn--sm" onClick={() => setForm({
                  id: m.id, title: m.title,
                  startsAt: m.startsAt?.slice(0, 16) || '', location: m.location || '',
                  agenda: m.agenda || '', minutes: m.minutes || '',
                  attendeeIds: m.attendeeIds || [], actionItems: m.actionItems || [],
                })}>Edit / minutes</button>
                <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={async () => {
                  await api(`/api/admin/v9/meetings/${m.id}`, { method: 'DELETE' }).catch(setError); reload();
                }}>Delete</button>
              </>
            )}
          </li>
        ))}</ul>
      </section>
    </>
  );
}

/* ================= staff files (26) ================= */
/* v11.4.2 Staff Files Drive-style icons */
export function fileTypeOf(f={}) {
  const name=String(f.name||'').toLowerCase(); const url=String(f.url||'').toLowerCase().split(/[?#]/)[0];
  const ext=(name.match(/\.([a-z0-9]+)$/)||url.match(/\.([a-z0-9]+)$/)||[])[1]||'';
  if (f.kind==='image'||['png','jpg','jpeg','webp','gif','svg'].includes(ext)) return {key:'image',label:ext?ext.toUpperCase():'IMAGE',color:'#7c3aed',bg:'#f3e8ff',glyph:'🖼'};
  if (f.kind==='video'||['mp4','webm','mov','m4v'].includes(ext)) return {key:'video',label:ext?ext.toUpperCase():'VIDEO',color:'#db2777',bg:'#fce7f3',glyph:'▶'};
  if (ext==='pdf'||name.endsWith(' pdf')) return {key:'pdf',label:'PDF',color:'#dc2626',bg:'#fee2e2',glyph:'PDF'};
  if (ext==='csv') return {key:'csv',label:'CSV',color:'#15803d',bg:'#dcfce7',glyph:'CSV'};
  if (['doc','docx'].includes(ext)) return {key:'word',label:'DOC',color:'#2563eb',bg:'#dbeafe',glyph:'W'};
  if (['xls','xlsx'].includes(ext)) return {key:'excel',label:'XLS',color:'#16a34a',bg:'#dcfce7',glyph:'X'};
  if (['txt','md','log'].includes(ext)||f.kind==='document') return {key:'txt',label:ext?ext.toUpperCase():'TXT',color:'#475569',bg:'#e2e8f0',glyph:'TXT'};
  return {key:'link',label:'LINK',color:'#0f766e',bg:'#ccfbf1',glyph:'↗'};
}
function FileIcon({file,large}) {
  const t=fileTypeOf(file);
  if (t.key==='image' && file.url && !String(file.url).startsWith('data:image/svg'))
    return <span className={`drive-icon drive-icon--thumb ${large?'is-large':''}`}><img src={file.url} alt="" loading="lazy" onError={(e)=>{e.currentTarget.remove();}}/><em>{t.label}</em></span>;
  return <span className={`drive-icon ${large?'is-large':''}`} style={{color:t.color,background:t.bg}} aria-hidden="true"><svg viewBox="0 0 48 56" width="100%" height="100%"><path d="M8 2h22l10 10v42H8z" fill="#fff" stroke="currentColor" strokeWidth="2"/><path d="M30 2v10h10" fill="currentColor" opacity=".25"/></svg><b>{t.glyph}</b><em>{t.label}</em></span>;
}
function FolderIcon(){return <span className="drive-folder-icon" aria-hidden="true"><svg viewBox="0 0 64 48"><path d="M3 8a5 5 0 0 1 5-5h14l6 7h28a5 5 0 0 1 5 5v24a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5z" fill="#fbbf24"/><path d="M3 16h58v23a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5z" fill="#f59e0b"/></svg></span>;}


/* v11.4.9 accurate file actions: fetch with auth -> blob -> object URL.
 * View = preview tab (no download attr), Download = save with correct
 * name/type, Print = clean print window with only the file content. */
export async function fetchStaffFile(f, mode) {
  const res = await fetch(`${API_BASE}/api/admin/v9/files/${f.id}/content?mode=${mode}`,
    { headers: { Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) throw new Error(`File could not be loaded (HTTP ${res.status})`);
  return res.blob();
}
export async function staffFileAction(f, mode, setError) {
  try {
    if (/^https:\/\//i.test(f.url || '') && !String(f.url).includes('/api/')) {
      window.open(f.url, '_blank', 'noopener'); return;
    }
    const blob = await fetchStaffFile(f, mode);
    const url = URL.createObjectURL(blob);
    if (mode === 'download') {
      const a = document.createElement('a'); a.href = url; a.download = f.name || 'file';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } else if (mode === 'print') {
      const w = window.open('', '_blank');
      if (!w) { window.open(url, '_blank', 'noopener'); return; }
      const type = blob.type || '';
      const body = type.startsWith('image/')
        ? `<img src="${url}" style="max-width:100%">`
        : type === 'application/pdf'
          ? `<embed src="${url}" type="application/pdf" style="width:100%;height:96vh">`
          : `<iframe src="${url}" style="width:100%;height:96vh;border:0"></iframe>`;
      w.document.write(`<!doctype html><title>${(f.name || 'Print').replace(/</g, '')}</title>`
        + `<style>@media print{body{margin:0}}</style>${body}`
        + '<script>window.onload=()=>setTimeout(()=>window.print(),350)<\/script>');
      w.document.close();
    } else {
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  } catch (e) { setError?.(e); }
}


export function FilePreview({ file, setError }) {
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  useEffect(() => {
    let revoke = '';
    fetchStaffFile(file, 'view').then(async (blob) => {
      const type = blob.type || file.mime || '';
      if (type.startsWith('text/') || type === 'text/csv' || /\.(txt|md|csv|log)$/i.test(file.name || '')) {
        setText((await blob.text()).slice(0, 20000));
      } else {
        revoke = URL.createObjectURL(blob); setUrl(revoke);
      }
    }).catch(setError);
    return () => { if (revoke) URL.revokeObjectURL(revoke); };
  }, [file.id]); // eslint-disable-line
  const type = file.mime || '';
  if (text) return <pre className="file-preview-text">{text}</pre>;
  if (!url) return <p className="adm-muted">Loading preview…</p>;
  if (type.startsWith('image/')) return <img className="file-preview-media" src={url} alt={file.name} />;
  if (type.startsWith('video/')) return <video className="file-preview-media" src={url} controls playsInline />;
  if (type.startsWith('audio/')) return <audio src={url} controls style={{ width: '100%' }} />;
  if (type === 'application/pdf') return <embed className="file-preview-pdf" src={url} type="application/pdf" />;
  return <p className="adm-muted">Preview not available for this file type — use Download below.</p>;
}

export function FilesTab({ setError, setNotice, me }) {
  const { data, reload } = useLoad('/api/admin/v9/files', setError);
  const [folderForm, setFolderForm] = useState({ name: '', description: '', allowedPermissions: '' });
  const [upload, setUpload] = useState({ folderId: '', name: '', description: '', file: [] });
  const [openFolder, setOpenFolder] = useState(null);
  const [view, setView] = useState('grid'); const [query, setQuery] = useState('');
  const [preview, setPreview] = useState(null);
  const [shareFile, setShareFile] = useState(null);
  const [anyFile, setAnyFile] = useState(null);
  const [visibility, setVisibility] = useState('staff');
  if (!data) return <div className="adm-skel" />;
  const permsList = (v) => v.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
  return (
    <>
      {data.canManage && (
        <section className="adm-card"><h3>New folder</h3>
          <div className="adm-form-grid">
            <label className="adm-field">Name
              <input value={folderForm.name}
                onChange={(e) => setFolderForm({ ...folderForm, name: e.target.value })} /></label>
            <label className="adm-field">Description
              <input value={folderForm.description}
                onChange={(e) => setFolderForm({ ...folderForm, description: e.target.value })} /></label>
            <label className="adm-field">Visible to permissions (comma list, blank = all staff)
              <input value={folderForm.allowedPermissions} placeholder="payroll.view, kb.view"
                onChange={(e) => setFolderForm({ ...folderForm, allowedPermissions: e.target.value })} /></label>
          </div>
          <button type="button" className="adm-btn adm-btn--primary" onClick={async () => {
            try {
              await api('/api/admin/v9/files/folders', {
                method: 'POST',
                body: { ...folderForm, allowedPermissions: permsList(folderForm.allowedPermissions) },
              });
              setFolderForm({ name: '', description: '', allowedPermissions: '' });
              setNotice('Folder created.'); reload();
            } catch (e) { setError(e); }
          }}>Create folder</button>
        </section>
      )}
      <section className="adm-card"><h3>Upload any file (max {data.maxUploadMb}MB)</h3>
        <div className="adm-form-grid">
          <label className="adm-field">Folder
            <select value={upload.folderId}
              onChange={(e) => setUpload({ ...upload, folderId: e.target.value })}>
              <option value="">Choose folder…</option>
              {data.folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select></label>
          <label className="adm-field">File name
            <input value={upload.name} onChange={(e) => setUpload({ ...upload, name: e.target.value })} /></label>
          <label className="adm-field">Description
            <input value={upload.description}
              onChange={(e) => setUpload({ ...upload, description: e.target.value })} /></label>
        </div>
        <label className="adm-field">Any file from device (any type, max {data.maxUploadMb}MB)
          <input type="file" onChange={(e) => {
            const f = e.target.files?.[0]; if (!f) return;
            const reader = new FileReader();
            reader.onload = () => setAnyFile({ url: reader.result, name: f.name, mime: f.type });
            reader.readAsDataURL(f);
            if (!upload.name) setUpload((u) => ({ ...u, name: f.name }));
          }} />
          {anyFile && <small>{anyFile.name} ready</small>}
          <small className="adm-muted">Executable files (.exe/.apk/.sh…) can be stored but never run on the server — only download files you trust.</small>
        </label>
        <label className="adm-field">Visibility
          <select value={visibility} onChange={(e) => setVisibility(e.target.value)}>
            <option value="staff">All staff</option>
            <option value="private">Private (only me + shared)</option>
            <option value="specific">Specific people (share after upload)</option>
            <option value="public">Public (admin only)</option>
          </select></label>
        <button type="button" className="adm-btn adm-btn--primary"
          disabled={!upload.folderId || !anyFile}
          onClick={async () => {
            try {
              await api('/api/admin/v9/files', {
                method: 'POST',
                body: {
                  folderId: upload.folderId, name: upload.name,
                  description: upload.description, file: anyFile, visibility,
                },
              });
              setUpload({ folderId: '', name: '', description: '', file: [] });
              setAnyFile(null);
              setNotice('File uploaded.'); reload();
            } catch (e) { setError(e); }
          }}>Upload</button>
      </section>
      <section className="adm-card drive-toolbar">
        <div><h3 style={{margin:0}}>📁 Staff Drive</h3><p className="adm-muted adm-small" style={{margin:'4px 0 0'}}>{data.folders.length} folder(s) · {data.files.length} file(s) · blank permission = all staff can view</p></div>
        <input className="drive-search" value={query} onChange={(e)=>setQuery(e.target.value)} placeholder="Search files…" aria-label="Search staff files" />
        <div className="drive-view-toggle" role="group" aria-label="View">
          <button type="button" className={view==='grid'?'is-on':''} onClick={()=>setView('grid')}>▦ Grid</button>
          <button type="button" className={view==='list'?'is-on':''} onClick={()=>setView('list')}>☰ List</button>
        </div>
      </section>
      {data.folders.map((folder, folderIdx) => {
        const files = data.files.filter((f) => f.folderId === folder.id && (!query || `${f.name} ${f.description||''} ${folder.name}`.toLowerCase().includes(query.toLowerCase())));
        const open = !!query || openFolder === folder.id || (openFolder === null && folderIdx === 0);
        return (
          <section className="adm-card drive-folder" key={folder.id}>
            <h3>
              <button type="button" className="adm-link-btn"
                onClick={() => setOpenFolder(open ? null : folder.id)}>
                <FolderIcon /> <span>{folder.name}</span> <small>({files.length} file{files.length===1?'':'s'}) {open ? '▾' : '▸'}</small>
              </button>
              {folder.allowedPermissions?.length > 0 && (
                <span className="adm-badge" style={{ marginLeft: 8 }}>
                  {folder.allowedPermissions.join(', ')}
                </span>
              )}
              {data.canManage && (
                <button type="button" className="adm-btn adm-btn--sm adm-btn--danger"
                  style={{ marginLeft: 8 }}
                  onClick={async () => {
                    if (!await confirmDialog(`Delete folder "${folder.name}" and its files?`)) return;
                    await api(`/api/admin/v9/files/folders/${folder.id}`, { method: 'DELETE' }).catch(setError);
                    reload();
                  }}>Delete folder</button>
              )}
            </h3>
            {folder.description && <p className="adm-muted adm-small">{folder.description}</p>}
            {open && (
              <div className={`drive-files drive-files--${view}`}>{files.map((f) => (
                <article className="drive-file" key={f.id}>
                  <button type="button" className="drive-file-main" onClick={() => setPreview(f)}>
                    <FileIcon file={f} large={view==='grid'} />
                    <span className="drive-file-text"><strong title={f.name}>{f.name}</strong>
                    <small>{fileTypeOf(f).label} · {f.uploaderName} · {fmtDT(f.createdAt)}{f.description ? ` · ${f.description}` : ''}</small></span>
                  </button>
                  <span className="drive-file-actions">
                  <button type="button" className="adm-btn adm-btn--sm" onClick={() => setPreview(f)}>👁 View</button>
                  <button type="button" className="adm-btn adm-btn--sm" onClick={() => setShareFile({ ...f, sharedWith: f.sharedWith || [] })}>🔗 Share</button>
                  <button type="button" className="adm-btn adm-btn--sm" onClick={async () => {
                    const name = await promptDialog('Rename file', f.name);
                    if (name) { await api(`/api/admin/v9/files/${f.id}`, { method: 'PATCH', body: { name } }).catch(setError); reload(); }
                  }}>✏️ Rename</button>
                  <button type="button" className="adm-btn adm-btn--sm" onClick={() => staffFileAction(f, 'download', setError)}>⬇ Download</button>
                  <button type="button" className="adm-btn adm-btn--sm" onClick={() => staffFileAction(f, 'print', setError)}>🖨 Print</button>
                  {(data.canManage || f.uploadedBy === me.user.id) && (
                    <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={async () => {
                      await api(`/api/admin/v9/files/${f.id}`, { method: 'DELETE' }).catch(setError); reload();
                    }}>Delete</button>
                  )}</span>
                </article>
              ))}</div>
            )}
            {open && files.length === 0 && <p className="adm-muted">No files in this folder yet.</p>}
          </section>
        );
      })}
      {data.folders.length === 0 && (
        <section className="adm-card"><p className="adm-muted" style={{ margin: 0 }}>
          No folders yet.{data.canManage ? ' Create one above.' : ' Ask admin to create a staff folder.'}
        </p></section>
      )}
      {preview && (
        <div className="ads-edit-overlay" role="dialog" aria-modal="true" aria-label={`Preview ${preview.name}`}>
          <div className="ads-edit-modal file-preview-modal">
            <h3>{preview.name}</h3>
            <p className="adm-muted adm-small">{fileTypeOf(preview).label} · {preview.visibility || 'staff'} · by {preview.uploaderName}
              {preview.executableWarning ? ' · ⚠️ Executable file — only download if you trust it' : ''}</p>
            <FilePreview file={preview} setError={setError} />
            <div className="idcard-popup-actions">
              <button type="button" className="btn btn-primary" onClick={() => staffFileAction(preview, 'download', setError)}>⬇ Download</button>
              <button type="button" className="btn btn-glass" onClick={() => { setShareFile({ ...preview, sharedWith: preview.sharedWith || [] }); }}>🔗 Share</button>
              <button type="button" className="btn btn-glass" onClick={() => staffFileAction(preview, 'print', setError)}>🖨 Print</button>
              <button type="button" className="btn btn-glass" onClick={() => setPreview(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
      {shareFile && (
        <div className="ads-edit-overlay" role="dialog" aria-modal="true" aria-label="Share file">
          <div className="ads-edit-modal">
            <h3>🔗 Share “{shareFile.name}” securely</h3>
            <p className="adm-muted adm-small">Only allowed users can open it — a copied link
              will NOT work for anyone else. Links expire in 7 days and need login.</p>
            <label className="adm-field">Visibility
              <select value={shareFile.visibility || 'staff'}
                onChange={(e) => setShareFile({ ...shareFile, visibility: e.target.value })}>
                <option value="private">Private (only me + shared)</option>
                <option value="specific">Specific people</option>
                <option value="staff">All staff</option>
                <option value="public">Public (admin only)</option>
              </select></label>
            <div className="task-member-list">
              {(data.staff || []).filter((u) => u.id !== me.user.id).map((u) => {
                const on = (shareFile.sharedWith || []).includes(u.id);
                return (
                  <button key={u.id} type="button" className={`task-member-chip${on ? ' on' : ''}`} aria-pressed={on}
                    onClick={() => setShareFile({ ...shareFile,
                      sharedWith: on ? shareFile.sharedWith.filter((x) => x !== u.id) : [...(shareFile.sharedWith || []), u.id] })}>
                    <span className="task-avatar">{(u.name || '?')[0].toUpperCase()}</span>{u.name}{on ? ' ✓' : ''}
                  </button>
                );
              })}
            </div>
            <div className="ads-edit-actions">
              <button type="button" className="btn btn-glass" onClick={() => setShareFile(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={async () => {
                try {
                  const d = await api(`/api/admin/v9/files/${shareFile.id}/share`, { method: 'POST',
                    body: { visibility: shareFile.visibility, sharedWith: shareFile.sharedWith } });
                  const link = `${window.location.origin}${d.sharePath}`;
                  if (navigator.share) await navigator.share({ title: shareFile.name, url: link }).catch(() => {});
                  else await navigator.clipboard?.writeText(link).catch(() => {});
                  setNotice(`Sharing saved — secure link copied. ${d.note}`);
                  setShareFile(null); reload();
                } catch (e) { setError(e); }
              }}>Save sharing + copy secure link</button>
            </div>
          </div>
        </div>
      )}

    </>
  );
}


/* ================= attendance admin control (A) + face admin ================= */
export function AttendanceControlTab({ setError, setNotice }) {
  const { data, reload } = useLoad('/api/admin/v9/attendance/manage?days=14', setError);
  const [form, setForm] = useState({
    userId: '', status: 'present', clockInAt: '', clockOutAt: '', reason: '',
  });
  const [editing, setEditing] = useState(null);
  if (!data) return <div className="adm-skel" />;
  const clockAct = async (userId, action) => {
    const reason = await promptDialog(`Reason for admin ${action} (audit log)`) || '';
    try {
      await api('/api/admin/v9/attendance/manage/clock', {
        method: 'POST', body: { userId, action, reason },
      });
      setNotice(`Admin ${action} recorded.`); reload();
    } catch (e) { setError(e); }
  };
  const faceAct = async (path, msg) => {
    try {
      const d = await api(path, { method: 'POST', body: {} });
      setNotice(d.message || msg); reload();
    } catch (e) { setError(e); }
  };
  return (
    <>
      {data.needsReview.length > 0 && (
        <p className="adm-banner adm-banner--error">
          {data.needsReview.length} auto-closed shift(s) need review — forgotten clock-outs
          were closed at shift end/midnight. Edit them below to correct the times.
        </p>
      )}
      <section className="adm-card"><h3>Staff clock status</h3>
        <div className="adm-table-wrap"><table className="adm-table">
          <thead><tr><th>Employee</th><th>Status</th><th>Face</th><th>Admin actions</th></tr></thead>
          <tbody>{data.staff.map((u) => (
            <tr key={u.id}><td><strong>{u.name || u.email}</strong><small className="adm-muted"> {u.email}</small></td>
              <td><span className={`adm-badge ${u.clockedIn ? 'adm-badge--ok' : ''}`}>
                {u.clockedIn ? 'Clocked in' : 'Clocked out'}</span></td>
              <td><span className={`adm-badge ${u.faceEnrolled ? 'adm-badge--ok' : 'adm-badge--bad'}`}>
                {u.faceEnrolled ? 'registered' : 'not registered'}</span></td>
              <td><span className="adm-inline-form">
                {!u.clockedIn && <button type="button" className="adm-btn adm-btn--sm"
                  onClick={() => clockAct(u.id, 'clock-in')}>Clock in</button>}
                {u.clockedIn && (
                  <>
                    <button type="button" className="adm-btn adm-btn--sm"
                      onClick={() => clockAct(u.id, 'break-start')}>Break start</button>
                    <button type="button" className="adm-btn adm-btn--sm"
                      onClick={() => clockAct(u.id, 'break-end')}>Break end</button>
                    <button type="button" className="adm-btn adm-btn--sm adm-btn--danger"
                      onClick={() => clockAct(u.id, 'clock-out')}>Clock out</button>
                  </>
                )}
                <button type="button" className="adm-btn adm-btn--sm"
                  onClick={async () => {
                    try {
                      const d = await api('/api/admin/v9/clock/bypass-grant', {
                        method: 'POST', body: { userId: u.id, hours: 12, reason: 'Admin granted from attendance control' },
                      });
                      setNotice(d.message); reload();
                    } catch (e) { setError(e); }
                  }}>Grant bypass</button>
                {u.faceEnrolled && (
                  <button type="button" className="adm-btn adm-btn--sm adm-btn--danger"
                    onClick={() => faceAct(`/api/admin/v9/face/reset/${u.id}`, 'Face reset.')}>
                    Reset face
                  </button>
                )}
              </span></td></tr>
          ))}</tbody>
        </table></div>
      </section>
      <section className="adm-card"><h3>Add entry / mark absent or leave</h3>
        <div className="adm-form-grid">
          <label className="adm-field">Employee
            <select value={form.userId} onChange={(e) => setForm({ ...form, userId: e.target.value })}>
              <option value="">Choose…</option>
              {data.staff.map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
            </select></label>
          <label className="adm-field">Status
            <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              <option value="present">Present (manual shift)</option>
              <option value="absent">Absent</option>
              <option value="leave">On leave</option>
            </select></label>
          <label className="adm-field">Clock in / date
            <input type="datetime-local" value={form.clockInAt}
              onChange={(e) => setForm({ ...form, clockInAt: e.target.value })} /></label>
          <label className="adm-field">Clock out
            <input type="datetime-local" value={form.clockOutAt}
              onChange={(e) => setForm({ ...form, clockOutAt: e.target.value })} /></label>
          <label className="adm-field">Reason (audit)
            <input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
        </div>
        <button type="button" className="adm-btn adm-btn--primary" onClick={async () => {
          try {
            await api('/api/admin/v9/attendance/manage/records', {
              method: 'POST',
              body: {
                ...form,
                clockInAt: form.clockInAt ? new Date(form.clockInAt).toISOString() : '',
                clockOutAt: form.clockOutAt ? new Date(form.clockOutAt).toISOString() : null,
              },
            });
            setNotice('Attendance entry added.'); reload();
          } catch (e) { setError(e); }
        }}>Add entry</button>
      </section>
      {editing && (
        <section className="adm-card"><h3>Edit record — {editing.userName}</h3>
          <div className="adm-form-grid">
            <label className="adm-field">Clock in
              <input type="datetime-local" value={editing.clockInAt?.slice(0, 16) || ''}
                onChange={(e) => setEditing({ ...editing, clockInAt: e.target.value })} /></label>
            <label className="adm-field">Clock out
              <input type="datetime-local" value={editing.clockOutAt?.slice(0, 16) || ''}
                onChange={(e) => setEditing({ ...editing, clockOutAt: e.target.value })} /></label>
            <label className="adm-field">Status
              <select value={editing.status || 'present'}
                onChange={(e) => setEditing({ ...editing, status: e.target.value })}>
                <option value="present">Present</option>
                <option value="absent">Absent</option>
                <option value="leave">On leave</option>
              </select></label>
            <label className="adm-field">Breaks (JSON: [{`{"startAt":"…","endAt":"…"}`}]
              <input value={JSON.stringify(editing.breaks || [])}
                onChange={(e) => {
                  try { setEditing({ ...editing, breaks: JSON.parse(e.target.value) }); } catch { /* typing */ }
                }} /></label>
          </div>
          <Toggle label="Needs review" checked={!!editing.needsReview}
            onChange={(on) => setEditing({ ...editing, needsReview: on })} />
          <div className="adm-toolbar">
            <button type="button" className="adm-btn adm-btn--primary" onClick={async () => {
              try {
                await api(`/api/admin/v9/attendance/manage/records/${editing.id}`, {
                  method: 'PATCH',
                  body: {
                    clockInAt: editing.clockInAt ? new Date(editing.clockInAt).toISOString() : null,
                    clockOutAt: editing.clockOutAt ? new Date(editing.clockOutAt).toISOString() : null,
                    status: editing.status, breaks: editing.breaks,
                    needsReview: editing.needsReview, reason: 'Corrected by admin',
                  },
                });
                setEditing(null); setNotice('Record corrected.'); reload();
              } catch (e) { setError(e); }
            }}>Save correction</button>
            <button type="button" className="adm-btn" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </section>
      )}
      <section className="adm-card"><h3>All records (14 days)</h3>
        <div className="adm-table-wrap"><table className="adm-table">
          <thead><tr><th>Employee</th><th>Clock in</th><th>Clock out</th><th>Worked</th><th>Flags</th><th>Note</th><th /></tr></thead>
          <tbody>{data.records.map((r) => (
            <tr key={r.id}><td>{r.userName}</td><td>{fmtDT(r.clockInAt)}</td>
              <td>{r.clockOutAt ? fmtDT(r.clockOutAt) : '—'}</td>
              <td>{fmtH(r.workedSeconds)}</td>
              <td>{(r.flags || []).map((f) => (
                <span key={f} className={`adm-badge ${f === 'needs-review' ? 'adm-badge--bad' : ''}`}>{f}</span>
              ))}</td>
              <td><small className="adm-muted">{r.note || ''}</small></td>
              <td><span className="adm-inline-form">
                <button type="button" className="adm-btn adm-btn--sm"
                  onClick={() => setEditing({ ...r })}>Edit</button>
                <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={async () => {
                  try {
                    const d = await api(`/api/admin/v9/attendance/manage/records/${r.id}`,
                      { method: 'DELETE', body: { reason: 'Deleted by admin' } });
                    setNotice(d.message || 'Record deleted.'); reload();
                  } catch (e) {
                    if (e.data?.approvalRequired) setNotice(e.data.message);
                    else setError(e);
                  }
                }}>Delete</button>
              </span></td></tr>
          ))}</tbody>
        </table></div>
      </section>
    </>
  );
}

/* ================= homepage offers manager (C) ================= */
export function OffersTab({ setError, setNotice }) {
  const { data, reload } = useLoad('/api/admin/banners', setError);
  const empty = {
    title: '', text: '', media: [], linkUrl: '', ctaLabel: '',
    bg: '#7c3aed', fg: '#ffffff', kind: 'offer', audience: 'all',
    startsAt: '', endsAt: '', enabled: true,
  };
  const [form, setForm] = useState(empty);
  const [editingId, setEditingId] = useState(null);
  if (!data) return <div className="adm-skel" />;
  const offers = data.banners.filter((b) => ['offer', 'ad', 'announcement'].includes(b.kind));
  const save = async () => {
    try {
      const body = {
        ...form, media: undefined,
        mediaUrl: form.media[0]?.url || '',
        startsAt: form.startsAt ? new Date(form.startsAt).toISOString() : null,
        endsAt: form.endsAt ? new Date(form.endsAt).toISOString() : null,
      };
      if (editingId) await api(`/api/admin/banners/${editingId}`, { method: 'PATCH', body });
      else await api('/api/admin/banners', { method: 'POST', body });
      setForm(empty); setEditingId(null);
      setNotice('Homepage offer saved — live on the user homepage.'); reload();
    } catch (e) { setError(e); }
  };
  return (
    <>
      <section className="adm-card"><h3>{editingId ? 'Edit homepage offer' : 'New ad / offer / announcement'}</h3>
        <p className="adm-muted adm-small">
          Shown in the Offers section on the user homepage. Media by link
          or upload from device (image, GIF or short video).
        </p>
        <div className="adm-offer-preview" style={{ background: form.bg, color: form.fg }}>
          {form.media[0] && <AttachmentPreview att={form.media[0]} />}
          <strong>{form.title || 'Offer title'}</strong>
          <span>{form.text || 'Offer text preview'}</span>
          {form.ctaLabel && <span className="adm-offer-cta">{form.ctaLabel}</span>}
        </div>
        <div className="adm-form-grid">
          <label className="adm-field">Title
            <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
          <label className="adm-field">Type
            <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
              <option value="offer">Offer</option>
              <option value="ad">Ad</option>
              <option value="announcement">Announcement</option>
            </select></label>
          <label className="adm-field">Audience
            <select value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}>
              <option value="all">Everyone</option>
              <option value="free">Free users</option>
              <option value="premium">Premium users</option>
            </select></label>
          <label className="adm-field">CTA link
            <input value={form.linkUrl} placeholder="/profile"
              onChange={(e) => setForm({ ...form, linkUrl: e.target.value })} /></label>
          <label className="adm-field">CTA button text
            <input value={form.ctaLabel} placeholder="Get offer"
              onChange={(e) => setForm({ ...form, ctaLabel: e.target.value })} /></label>
          <label className="adm-field">Background
            <input type="color" value={form.bg} onChange={(e) => setForm({ ...form, bg: e.target.value })} /></label>
          <label className="adm-field">Text colour
            <input type="color" value={form.fg} onChange={(e) => setForm({ ...form, fg: e.target.value })} /></label>
          <label className="adm-field">Starts
            <input type="datetime-local" value={form.startsAt}
              onChange={(e) => setForm({ ...form, startsAt: e.target.value })} /></label>
          <label className="adm-field">Ends
            <input type="datetime-local" value={form.endsAt}
              onChange={(e) => setForm({ ...form, endsAt: e.target.value })} /></label>
        </div>
        <AttachmentField single label="Banner media (image / GIF / video — upload or link)"
          value={form.media} onChange={(list) => setForm({ ...form, media: list })} />
        <label className="adm-field">Text
          <textarea rows="2" value={form.text}
            onChange={(e) => setForm({ ...form, text: e.target.value })} /></label>
        <Toggle label="Enabled" checked={form.enabled}
          onChange={(on) => setForm({ ...form, enabled: on })} />
        <div className="adm-toolbar">
          <button type="button" className="adm-btn adm-btn--primary" onClick={save}>
            {editingId ? 'Save offer' : 'Publish offer'}
          </button>
          {editingId && <button type="button" className="adm-btn"
            onClick={() => { setEditingId(null); setForm(empty); }}>Cancel edit</button>}
        </div>
      </section>
      <section className="adm-card"><h3>Homepage offers</h3>
        {offers.length === 0 && <p className="adm-muted">No offers yet — publish one above.</p>}
        <ul className="adm-mini">{offers.map((b) => (
          <li key={b.id}><span className="adm-swatch" style={{ background: b.bg }} />
            <span className="grow"><strong>{b.title || b.text}</strong>
              <small>{b.kind} · {b.audience}{b.startsAt ? ` · from ${fmtDT(b.startsAt)}` : ''}
                {b.endsAt ? ` · until ${fmtDT(b.endsAt)}` : ''}</small></span>
            <Toggle label="On" checked={b.enabled !== false} onChange={async (on) => {
              await api(`/api/admin/banners/${b.id}`, { method: 'PATCH', body: { enabled: on } }).catch(setError);
              reload();
            }} />
            <button type="button" className="adm-btn adm-btn--sm" onClick={() => {
              setEditingId(b.id);
              setForm({
                ...empty, ...b,
                media: b.mediaUrl ? [{ url: b.mediaUrl, kind: b.mediaType }] : [],
                startsAt: b.startsAt?.slice(0, 16) || '', endsAt: b.endsAt?.slice(0, 16) || '',
              });
            }}>Edit</button>
            <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={async () => {
              await api(`/api/admin/banners/${b.id}`, { method: 'DELETE' }).catch(setError); reload();
            }}>Delete</button>
          </li>
        ))}</ul>
      </section>
    </>
  );
}
