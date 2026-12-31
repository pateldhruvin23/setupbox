import { useCallback, useEffect, useRef, useState } from 'react';
import { confirmDialog, promptDialog } from './confirmDialog.jsx';
import QRCode from 'qrcode';
import { api, getSocket } from './api.js';

/* v10.10 advanced remote access panel: devices, permissions, lock
   modes, scenes, multi-TV, touchpad, health, audit. */

const PERM_LABELS = [
  ['channel', 'Change channel'], ['volume', 'Volume'], ['guide', 'Guide'],
  ['playback', 'Play / pause'], ['premium', 'Premium channels'],
  ['kidsOnly', 'Kids-safe channels only'],
];
const fmtWhen = (x) => (x ? new Date(x).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');

export function RemoteHealth({ tvId }) {
  const [ms, setMs] = useState(null);
  const [connected, setConnected] = useState(true);
  const [lastAck, setLastAck] = useState('');
  useEffect(() => {
    const socket = getSocket();
    const ping = () => {
      const t0 = performance.now();
      socket.emit('remote:health-ping', { at: Date.now() }, (ack) => {
        if (ack?.ok) { setMs(Math.round(performance.now() - t0)); setLastAck(new Date().toLocaleTimeString('en-GB')); }
      });
    };
    ping();
    const t = setInterval(ping, 5000);
    const on = () => { setConnected(true); ping(); };
    const off = () => setConnected(false);
    socket.on('connect', on); socket.on('disconnect', off);
    if (tvId) socket.emit('remote:presence', { tvId, role: 'remote' });
    return () => { clearInterval(t); socket.off('connect', on); socket.off('disconnect', off); };
  }, [tvId]);
  const quality = ms == null ? 'measuring…' : ms < 80 ? 'excellent' : ms < 200 ? 'good' : ms < 500 ? 'fair' : 'poor';
  return (
    <p className="remote-health" role="status">
      <span className={`health-dot ${connected ? 'on' : 'off'}`} />
      {connected ? 'Connected' : 'Reconnecting…'} · latency {ms == null ? '—' : `${ms} ms`} ({quality})
      {lastAck && <> · last ack {lastAck}</>}
    </p>
  );
}

export function AdvancedRemote({ user, tvId, tvs, channels, isOwner, command, setTvId, setNotice, setError }) {
  const [data, setData] = useState(null);
  const [grants, setGrants] = useState([]);
  const [requests, setRequests] = useState([]);
  const [audit, setAudit] = useState([]);
  const [scenes, setScenes] = useState([]);
  const [presets, setPresets] = useState([]);
  const [rename, setRename] = useState('');
  const [kidsPin, setKidsPin] = useState('');
  const [sendChannel, setSendChannel] = useState('');
  const [allTvs, setAllTvs] = useState(false);
  const [guestForm, setGuestForm] = useState({
    name: '', pin: '', preset: 'tonight',
    permissions: { channel: true, volume: true, guide: true, playback: true, premium: false, kidsOnly: false },
  });
  const [created, setCreated] = useState(null);
  const [qr, setQr] = useState('');
  const [sceneForm, setSceneForm] = useState({ name: '', channelId: '', volume: 60, quality: '1080', scheduleTime: '' });
  const [searchText, setSearchText] = useState('');
  const touchRef = useRef(null);

  const load = useCallback(async () => {
    if (!user || !tvId) return;
    try {
      const [d, sc] = await Promise.all([
        api(`/api/tvs/${tvId}/devices`), api('/api/remote/scenes'),
      ]);
      setData(d); setRename(d.tv?.name || '');
      setScenes(sc.scenes || []); setPresets(sc.presets || []);
      if (isOwner) {
        const [g, r, a] = await Promise.all([
          api(`/api/tvs/${tvId}/grants`), api(`/api/tvs/${tvId}/requests`),
          api(`/api/tvs/${tvId}/remote-audit`),
        ]);
        setGrants(g.grants || []); setRequests(r.requests || []); setAudit(a.audit || []);
      }
    } catch (e) { /* older backend: panel stays quiet */ }
  }, [user, tvId, isOwner]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const socket = getSocket();
    const onReq = () => load();
    const onPingBack = () => { navigator.vibrate?.([80, 40, 80]); setNotice?.('📺 TV pinged back — found it!'); };
    socket.on('remote:request', onReq);
    socket.on('remote:ping-back', onPingBack);
    socket.on('remote:presence', onReq);
    return () => {
      socket.off('remote:request', onReq);
      socket.off('remote:ping-back', onPingBack);
      socket.off('remote:presence', onReq);
    };
  }, [load, setNotice]);

  if (!user) return null;
  const act = async (fn, msg) => {
    try { setError?.(''); const r = await fn(); if (msg) setNotice?.(msg); await load(); return r; }
    catch (e) { setError?.(e.message); return null; }
  };
  const lockMode = data?.settings?.lockMode || 'off';

  const createGuestLink = async (e) => {
    e.preventDefault();
    const d = await act(() => api(`/api/tvs/${tvId}/grants`, { method: 'POST', body: guestForm }));
    if (d) {
      setCreated(d);
      const url = `${window.location.origin}/remote?guest=${d.guest.guestCode}`;
      QRCode.toDataURL(url, { width: 220, margin: 1 }).then(setQr).catch(() => setQr(''));
      setNotice?.('Guest link created — share QR/link + PIN.');
    }
  };

  const swipe = (e) => {
    const t = e.changedTouches?.[0] || e;
    if (e.type === 'touchstart' || e.type === 'pointerdown') {
      touchRef.current = { x: t.clientX, y: t.clientY };
      return;
    }
    const start = touchRef.current; touchRef.current = null;
    if (!start) return;
    const dx = t.clientX - start.x; const dy = t.clientY - start.y;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
      command({ type: dx > 0 ? 'channelUp' : 'channelDown' });
    } else if (Math.abs(dy) > 50) {
      command({ type: dy < 0 ? 'volumeUp' : 'volumeDown' });
    }
  };
  const cursor = (dx, dy, action = 'move') => getSocket().emit('remote:cursor', { tvId, dx, dy, action });

  return (
    <section className="pair-panel advanced-remote" id="advanced-remote">
      <h3>📱 Advanced remote</h3>
      <RemoteHealth tvId={tvId} />

      {/* Multi-TV switcher + send channel */}
      {tvs?.length > 0 && (
        <div className="adv-block">
          <h4>Your TVs</h4>
          <div className="tv-switcher">
            {tvs.map((t) => (
              <button key={t.id} type="button" className={t.id === tvId ? 'on' : ''}
                onClick={() => setTvId(t.id)}>
                📺 {t.name}{t.id === tvId ? ' · controlling' : ''}
              </button>
            ))}
          </div>
          <div className="row">
            <select aria-label="Channel to send" value={sendChannel}
              onChange={(e) => setSendChannel(e.target.value)}>
              <option value="">Send channel…</option>
              {(channels || []).map((c) => <option key={c.id} value={c.id}>{c.channelNumber} {c.name}</option>)}
            </select>
            <label className="inline-check">
              <input type="checkbox" checked={allTvs} onChange={(e) => setAllTvs(e.target.checked)} /> All TVs sync
            </label>
            <button type="button" className="btn btn-glass btn-sm" disabled={!sendChannel}
              onClick={() => act(() => api('/api/remote/send-channel', {
                method: 'POST',
                body: { channelId: sendChannel, tvIds: [tvId], allTvs },
              }), allTvs ? 'Channel sent to all TVs 📺' : 'Channel sent to TV 📺')}>
              Send
            </button>
            <button type="button" className="btn btn-glass btn-sm"
              onClick={() => act(() => api(`/api/tvs/${tvId}/ping-tv`, { method: 'POST', body: { sound: true } }),
                'Pinging TV — look for the big flashing code 🔊')}>
              🔊 Find my TV
            </button>
          </div>
        </div>
      )}

      {/* Scenes */}
      <div className="adv-block">
        <h4>🎬 Scenes — one tap</h4>
        <div className="scene-row">
          {presets.map((p) => (
            <button key={p.key} type="button" className="scene-btn"
              onClick={() => act(() => api(`/api/remote/scenes/preset/${p.key}/run`, {
                method: 'POST', body: { tvIds: allTvs ? tvs.map((t) => t.id) : [tvId] },
              }), `${p.name} scene on 🎬`)}>
              {p.name}<small>vol {p.volume}% · {p.quality}p · lights {p.lights}</small>
            </button>
          ))}
          {scenes.map((s) => (
            <span key={s.id} className="scene-btn-wrap">
              <button type="button" className="scene-btn"
                onClick={() => act(() => api(`/api/remote/scenes/${s.id}/run`, {
                  method: 'POST', body: { tvIds: [tvId] },
                }), `${s.name} scene on 🎬`)}>
                {s.emoji} {s.name}
                <small>vol {s.volume}%{s.scheduleTime ? ` · daily ${s.scheduleTime}` : ''}</small>
              </button>
              <button type="button" className="link danger"
                onClick={() => act(() => api(`/api/remote/scenes/${s.id}`, { method: 'DELETE' }))}>delete</button>
            </span>
          ))}
        </div>
        <form className="form inset" onSubmit={async (e) => {
          e.preventDefault();
          await act(() => api('/api/remote/scenes', {
            method: 'POST', body: { ...sceneForm, tvId },
          }), 'Scene saved 🎬');
          setSceneForm({ name: '', channelId: '', volume: 60, quality: '1080', scheduleTime: '' });
        }}>
          <div className="form-grid">
            <label>Scene name<input required placeholder="e.g. Cricket Night" value={sceneForm.name}
              onChange={(e) => setSceneForm({ ...sceneForm, name: e.target.value })} /></label>
            <label>Channel
              <select value={sceneForm.channelId} onChange={(e) => setSceneForm({ ...sceneForm, channelId: e.target.value })}>
                <option value="">Keep current</option>
                {(channels || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <label>Volume {sceneForm.volume}%
              <input type="range" min="0" max="100" value={sceneForm.volume}
                onChange={(e) => setSceneForm({ ...sceneForm, volume: Number(e.target.value) })} />
            </label>
            <label>Schedule daily (optional)
              <input type="time" value={sceneForm.scheduleTime}
                onChange={(e) => setSceneForm({ ...sceneForm, scheduleTime: e.target.value })} />
            </label>
          </div>
          <button className="btn btn-glass full">Save scene</button>
        </form>
      </div>

      {/* Touchpad + cursor + keyboard */}
      <div className="adv-block">
        <h4>🖱️ Touchpad</h4>
        <div className="touchpad" role="application" aria-label="Touchpad: swipe left/right channel, up/down volume"
          onTouchStart={swipe} onTouchEnd={swipe}>
          Swipe ← → channel · ↑ ↓ volume
        </div>
        <div className="cursor-pad" aria-label="Guide cursor">
          <span />
          <button type="button" onClick={() => cursor(0, -60)}>▲</button><span />
          <button type="button" onClick={() => cursor(-60, 0)}>◀</button>
          <button type="button" onClick={() => cursor(0, 0, 'click')}>OK</button>
          <button type="button" onClick={() => cursor(60, 0)}>▶</button>
          <span />
          <button type="button" onClick={() => cursor(0, 60)}>▼</button><span />
        </div>
        <div className="row">
          <input aria-label="Type on TV search" placeholder="Type on TV search…"
            value={searchText}
            onChange={(e) => {
              setSearchText(e.target.value);
              getSocket().emit('remote:search-text', { tvId, text: e.target.value });
            }} />
        </div>
      </div>

      {isOwner && data && (
        <>
          {/* Device manager */}
          <div className="adv-block">
            <h4>🔐 Devices &amp; sessions</h4>
            <p className="muted small">
              {data.tv.online ? '🟢 TV online' : '⚪ TV offline'} · {data.tv.controllersOnline} controller(s) online
              · pairing code <strong className="code-inline">{data.tv.pairingCode}</strong> (rotates after each pair)
            </p>
            <form className="row" onSubmit={(e) => {
              e.preventDefault();
              act(() => api(`/api/tvs/${tvId}/rename`, { method: 'PATCH', body: { name: rename } }), 'TV renamed 📺');
            }}>
              <input aria-label="TV name" placeholder="Living Room / Bedroom" value={rename}
                onChange={(e) => setRename(e.target.value)} />
              <button className="btn btn-glass btn-sm">Rename TV</button>
              <button type="button" className="btn btn-glass btn-sm"
                onClick={() => act(() => api(`/api/tvs/${tvId}/pairing/rotate`, { method: 'POST', body: {} }), 'New pairing code on TV 🔐')}>
                Rotate code
              </button>
            </form>
            <div className="show-list">
              {data.devices.map((d) => (
                <div key={d.id} className="show-row">
                  <span className="guide-name">
                    {d.online ? '🟢' : '⚪'} {d.kind === 'tv' ? '📺' : '📱'} {d.name}
                    <small>
                      last seen {fmtWhen(d.lastSeenAt)}
                      {d.sessionExpiresAt ? ` · session till ${fmtWhen(d.sessionExpiresAt)}` : ''}
                      {d.revoked ? ' · revoked' : ''}
                    </small>
                  </span>
                  {!d.revoked && d.kind !== 'tv' && (
                    <button type="button" className="btn btn-danger-ghost btn-sm"
                      onClick={() => act(() => api(`/api/tvs/${tvId}/devices/${d.id}/revoke`, { method: 'POST', body: {} }), 'Device revoked')}>
                      Revoke
                    </button>
                  )}
                </div>
              ))}
              {!data.devices.length && <p className="muted small">No devices yet — pair a phone to see it here.</p>}
            </div>
            <button type="button" className="btn btn-danger-ghost btn-sm"
              onClick={async () => { if (await confirmDialog('Revoke ALL remote phones/guests and rotate pairing code?')) act(() => api(`/api/tvs/${tvId}/devices/revoke-all`, { method: 'POST', body: {} }), 'All remotes revoked 🔐'); }}>
              Revoke all remotes
            </button>
          </div>

          {/* Lock modes */}
          <div className="adv-block">
            <h4>🔒 Lock mode: {lockMode}</h4>
            <div className="scene-row">
              {[['off', 'Off'], ['owner', '👑 Owner only'], ['kids', '🧒 Kids lock'],
                ['party', '🎉 Party mode'], ['approve', '✋ Approve requests']].map(([mode, label]) => (
                <button key={mode} type="button" className={`scene-btn ${lockMode === mode ? 'on' : ''}`}
                  onClick={() => act(() => api(`/api/tvs/${tvId}/lock-mode`, {
                    method: 'POST', body: { mode, kidsPin: kidsPin || undefined },
                  }), `Lock mode: ${label}`)}>
                  {label}
                </button>
              ))}
            </div>
            <label>Kids PIN (4–8 digits, needed for kids lock)
              <input inputMode="numeric" placeholder={data.settings.kidsPinSet ? 'PIN is set — type to change' : 'e.g. 2468'}
                value={kidsPin} onChange={(e) => setKidsPin(e.target.value)} />
            </label>
            <p className="muted small">Party = guests channel+volume only. Approve = guest asks, you approve here. Kids = PIN to unlock.</p>
            {requests.filter((r) => r.status === 'pending').map((r) => (
              <div key={r.id} className="show-row">
                <span className="guide-name">✋ {r.name} wants control<small>{fmtWhen(r.createdAt)}</small></span>
                <button type="button" className="btn btn-primary btn-sm"
                  onClick={() => act(() => api(`/api/tvs/${tvId}/requests/${r.id}/decide`, { method: 'POST', body: { approve: true } }), 'Approved ✅')}>
                  Approve
                </button>
                <button type="button" className="btn btn-danger-ghost btn-sm"
                  onClick={() => act(() => api(`/api/tvs/${tvId}/requests/${r.id}/decide`, { method: 'POST', body: { approve: false } }), 'Denied')}>
                  Deny
                </button>
              </div>
            ))}
          </div>

          {/* Guest permissions + link/QR */}
          <div className="adv-block">
            <h4>🎟️ Guest access with permissions</h4>
            <form className="form inset" onSubmit={createGuestLink}>
              <div className="form-grid">
                <label>Guest name<input placeholder="e.g. Sam" value={guestForm.name}
                  onChange={(e) => setGuestForm({ ...guestForm, name: e.target.value })} /></label>
                <label>PIN<input required inputMode="numeric" placeholder="1234" value={guestForm.pin}
                  onChange={(e) => setGuestForm({ ...guestForm, pin: e.target.value })} /></label>
                <label>Valid for
                  <select value={guestForm.preset} onChange={(e) => setGuestForm({ ...guestForm, preset: e.target.value })}>
                    <option value="1h">1 hour</option>
                    <option value="tonight">Tonight</option>
                    <option value="7d">7 days</option>
                  </select>
                </label>
              </div>
              <div className="perm-grid">
                {PERM_LABELS.map(([key, label]) => (
                  <label key={key} className="inline-check">
                    <input type="checkbox" checked={!!guestForm.permissions[key]}
                      onChange={(e) => setGuestForm({
                        ...guestForm,
                        permissions: { ...guestForm.permissions, [key]: e.target.checked },
                      })} /> {label}
                  </label>
                ))}
              </div>
              <button className="btn btn-glass full">Create guest link + QR</button>
            </form>
            {created && (
              <div className="guest-created notice" role="status">
                <p>Code <strong className="code-inline">{created.guest.guestCode}</strong> · PIN <strong className="code-inline">{created.pin}</strong>
                  · till {fmtWhen(created.guest.expiresAt)}</p>
                {qr && <img className="guest-qr" src={qr} alt="Guest remote QR code" />}
                <p className="muted small">{window.location.origin}/remote?guest={created.guest.guestCode}</p>
              </div>
            )}
            <div className="show-list">
              {grants.map((g) => (
                <div key={g.id} className="show-row">
                  <span className="guide-name">{g.name || 'Guest'}
                    <small>
                      {Object.entries(g.permissions || {}).filter(([, x]) => x).map(([k]) => k).join(', ')}
                      {' · till '}{fmtWhen(g.expiresAt)}{g.revoked ? ' · revoked' : ''}
                    </small>
                  </span>
                  {!g.revoked && (
                    <button type="button" className="btn btn-danger-ghost btn-sm"
                      onClick={() => act(() => api(`/api/tvs/${tvId}/grants/${g.id}`, {
                        method: 'PATCH', body: { revoked: true },
                      }), 'Access revoked')}>
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Audit */}
          <div className="adv-block">
            <h4>🧾 Who did what</h4>
            <div className="audit-list">
              {audit.slice(0, 20).map((a) => (
                <p key={a.id} className="muted small">
                  {fmtWhen(a.at || a.createdAt)} — <strong>{a.actorName || 'Owner'}</strong> {a.action}
                </p>
              ))}
              {!audit.length && <p className="muted small">No remote activity yet.</p>}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
