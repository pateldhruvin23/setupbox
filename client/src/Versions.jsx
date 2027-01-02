import { useEffect, useState } from 'react';
import { api } from './api.js';

/* v11.4.9 Versions page: Admin always; users only if admin allows. */
export function VersionList({ data }) {
  if (!data) return <p className="muted">Loading version history…</p>;
  return (
    <div className="versions-list">
      {data.versions.map((v) => (
        <article key={v.version} className={`version-card${v.version === data.current ? ' is-current' : ''}`}>
          <header>
            <strong>v{v.version}</strong>
            {v.version === data.current && <em className="version-live">● Current live version</em>}
            <span>{v.date}</span>
          </header>
          <h3>{v.title}</h3>
          <ul>{v.details.map((d, i) => <li key={i}>{d}</li>)}</ul>
        </article>
      ))}
    </div>
  );
}

export function VersionsPage() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    api('/api/versions').then(setData)
      .catch((e) => setErr(e.status === 404
        ? 'Version history is not public yet — admin has not switched it on.'
        : e.message));
  }, []);
  return (
    <main className="page versions-page">
      <div className="section-head"><div>
        <p className="eyebrow">Telnexa</p><h1>Version history</h1>
        <p className="muted">What changed in each Telnexa update, in plain language.</p>
      </div></div>
      {err ? <p className="notice banner" role="status">{err}</p> : <VersionList data={data} />}
    </main>
  );
}

export function VersionsAdmin() {
  const [data, setData] = useState(null);
  const [msg, setMsg] = useState('');
  const load = () => api('/api/versions').then(setData).catch((e) => setMsg(e.message));
  useEffect(load, []);
  const toggle = async (on) => {
    try {
      const cur = await api('/api/admin/settings');
      const settings = structuredClone(cur.settings);
      settings.v1149 = { ...(settings.v1149 || {}), showVersionsToUsers: on };
      await api('/api/admin/settings', { method: 'PATCH', body: { settings } });
      setMsg(on ? 'Version history is now visible to users at /versions ✓'
        : 'Version history hidden from users (admin only) ✓');
      load();
    } catch (e) { setMsg(e.message); }
  };
  return (
    <section className="panel v109-panel versions-admin">
      <div className="ads-admin-head"><h3>🧾 Telnexa versions</h3>
        <span>Current live: v{data?.current || '…'}</span></div>
      <label className="versions-toggle">
        <input type="checkbox" checked={!!data?.showToUsers}
          onChange={(e) => toggle(e.target.checked)} />
        Show version history to users (/versions page + footer link)
      </label>
      {msg && <p role="status">{msg}</p>}
      <VersionList data={data} />
    </section>
  );
}
