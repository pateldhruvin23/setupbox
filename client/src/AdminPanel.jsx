import { useCallback, useEffect, useMemo, useState } from 'react';
import { confirmDialog, promptDialog } from './confirmDialog.jsx';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { api, API_BASE, getToken } from './api.js';
import { fmtNum, fmtWatchTime } from './v6.js';
import {
  LiveTab, ActivityTab, RolesTab, TasksTab, AttendanceTab, PerformanceTab,
  ChatTab, ApprovalsTab, SecurityTab, BulkBar, ScheduledTab, BannersTab,
  AdvancedAnalyticsTab, AlertsTab, FlagsTab, HealthTab, ClockButton,
  EmployeeMetaEditor, GlobalSettingsTab,
} from './AdminV8.jsx';
import {
  BillingTab, PromoTab, MyProfileTab, StaffProfilesTab, LeaveTab, RotaTab,
  PayrollTab, OnboardingTab, KbTab, MeetingsTab, FilesTab,
  AttendanceControlTab, OffersTab, ClockGate, FaceClockButton,
} from './AdminV9.jsx';
import { AdsAdmin, CricketAdmin } from './V109.jsx';
import { VersionsAdmin } from './Versions.jsx';
import { BillsAdmin, FinanceAdmin } from './Finance.jsx';
import AiTeamTab from './AiTeam.jsx';
import { AdminChannelHealth, AiSchedulerAdmin, AvailabilityEditor } from './AiV101.jsx';
import './admin.css';

/**
 * Telnexa Admin (/admin) — v6.1 white professional dashboard, fully
 * separate from the main app's teal cinema theme.
 *
 * Roles: super_admin (full access, manages employees) and employee
 * (only the features their permission toggles allow). Sections and
 * buttons render from GET /api/admin/me permissions; the server
 * enforces the same keys per endpoint. (Studio lives at /studio;
 * old /admin?join=CODE share links redirect there.)
 */
const Icon = ({ d, size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d.split('|').map((p, i) => <path key={i} d={p} />)}
  </svg>
);
const I = {
  shield: 'M12 3l8 3v6c0 4.5-3.2 7.6-8 9-4.8-1.4-8-4.5-8-9V6z|M9 12l2 2 4-4',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z|M22 21v-2a4 4 0 0 0-3-3.9|M16 3.1a4 4 0 0 1 0 7.8',
  tv: 'M3 5h18v12H3z|M9 21h6',
  chart: 'M4 20V10|M10 20V4|M16 20v-7|M22 20H2',
  mega: 'M3 11l14-6v14L3 13z|M7 13v6a2 2 0 0 0 4 0v-4',
  home: 'M3 11l9-8 9 8|M5 10v10h14V10',
  search: 'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12z|M20 20l-3.8-3.8',
  play: 'M7 4l13 8-13 8z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z|M12 7v5l3 2',
  eye: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z|M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  briefcase: 'M3 8h18v12H3z|M9 8V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v3|M3 13h18',
  list: 'M8 6h13|M8 12h13|M8 18h13|M3.5 6h.01|M3.5 12h.01|M3.5 18h.01',
  x: 'M6 6l12 12|M18 6L6 18',
  back: 'M15 5l-7 7 7 7',
  download: 'M12 4v11|M6 11l6 6 6-6|M4 20h16',
  mail: 'M3 6h18v12H3z|M3 7l9 6 9-6',
};
const asList = (d, key) => (Array.isArray(d) ? d : d?.[key] || []);
const fmtDate = (iso) => (iso
  ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const fmtDateTime = (iso) => (iso
  ? new Date(iso).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  }) : '—');
const dayLabel = (day) => {
  if (!day) return '';
  const d = new Date(`${String(day).slice(0, 10)}T00:00:00`);
  return Number.isNaN(d.getTime()) ? String(day).slice(5)
    : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};
const roleLabel = (r) => ({
  super_admin: 'Super admin', admin: 'Super admin', employee: 'Employee', user: 'User',
}[r] || r || 'User');

function Avatar({ user }) {
  const src = user?.avatarUrl || user?.avatar_url;
  return (
    <span className="adm-avatar">
      {src ? <img src={src} alt="" /> : (user?.name || user?.email || '?').slice(0, 1).toUpperCase()}
    </span>
  );
}

function Toggle({ checked, onChange, label, hint, disabled }) {
  return (
    <label className="adm-perm-row">
      <span>{label}{hint && <small>{hint}</small>}</span>
      <span className="adm-switch">
        <input type="checkbox" checked={!!checked} disabled={disabled}
          aria-label={label} onChange={(e) => onChange(e.target.checked)} />
        <i />
      </span>
    </label>
  );
}

/** Grouped permission toggle switches (shared by add + edit employee). */
function PermissionToggles({ defs, value, onChange }) {
  const groups = useMemo(() => {
    const out = [];
    for (const d of defs || []) {
      let g = out.find((x) => x.name === d.group);
      if (!g) { g = { name: d.group, items: [] }; out.push(g); }
      g.items.push(d);
    }
    return out;
  }, [defs]);
  const set = (key, on) => onChange(on
    ? [...new Set([...value, key])]
    : value.filter((k) => k !== key));
  return (
    <div>
      {groups.map((g) => (
        <div key={g.name} className="adm-perm-group">
          <h4>{g.name}</h4>
          {g.items.map((d) => (
            <Toggle key={d.key} label={d.label} hint={d.hint}
              checked={value.includes(d.key)} onChange={(on) => set(d.key, on)} />
          ))}
        </div>
      ))}
    </div>
  );
}

async function downloadExport(kind, setError) {
  try {
    const res = await fetch(`${API_BASE}/api/admin/export/${kind}`, {
      headers: { Authorization: `Bearer ${getToken()}` },
    });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `telnexa-${kind}.csv`; a.click();
    URL.revokeObjectURL(url);
  } catch (e) { setError(e); }
}

function StatCard({ label, value, icon }) {
  return (
    <div className="adm-stat">
      <span className="adm-stat-icon"><Icon d={icon} size={18} /></span>
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function BarChart({ title, rows, valueKey, format = fmtNum }) {
  const max = Math.max(1, ...rows.map((r) => Number(r[valueKey]) || 0));
  return (
    <section className="adm-card">
      <h3>{title}</h3>
      {rows.length === 0 ? <p className="adm-muted adm-small">No data yet.</p> : (
        <div className="adm-bars" role="img" aria-label={title}>
          {rows.map((r, i) => {
            const v = Number(r[valueKey]) || 0;
            const every = Math.ceil(rows.length / 8 || 1);
            return (
              <div key={r.day || i} className="adm-bar-col" title={`${dayLabel(r.day)}: ${format(v)}`}>
                <span className="adm-bar-value">{v && i % every === 0 ? format(v) : ''}</span>
                <span className="adm-bar-track">
                  <i style={{ height: `${Math.max(v ? 4 : 0, Math.round((v / max) * 100))}%` }} />
                </span>
                <span className="adm-bar-label">{i % every === 0 ? dayLabel(r.day) : ''}</span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function TopTable({ title, rows, nameKey = 'name' }) {
  return (
    <section className="adm-card">
      <h3>{title}</h3>
      {rows.length === 0 ? <p className="adm-muted adm-small">No data yet.</p> : (
        <ul className="adm-mini">
          {rows.map((r, i) => (
            <li key={r.id || i}>
              <span className="adm-num">{i + 1}</span>
              <span className="grow">
                <strong>{r[nameKey] || r.title || r.channelName || '—'}</strong>
                <small>{fmtNum(r.plays ?? r.views)} plays · {fmtWatchTime(r.watchSeconds)}</small>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function OverviewTab({ setError }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    api('/api/admin/overview').then(setData).catch(setError).finally(() => setLoading(false));
  }, [setError]);
  if (loading) return <><div className="adm-skel" /><div className="adm-skel" /></>;
  if (!data) return <p className="adm-muted">Overview unavailable.</p>;
  const t = data.totals || {};
  const cards = [
    ['Users', t.users, I.users], ['Channels', t.channels, I.tv],
    ['Shows', t.shows, I.play], ['TVs paired', t.tvs, I.tv],
    ['Store channels', t.storeChannels, I.eye], ['Push devices', t.pushSubs, I.mega],
  ].filter(([, v]) => v != null);
  return (
    <>
      <div className="adm-stats">
        {cards.map(([label, v, icon]) => (
          <StatCard key={label} label={label} value={fmtNum(v)} icon={icon} />
        ))}
      </div>
      <div className="adm-two">
        <section className="adm-card">
          <h3>Recent users</h3>
          {(data.recentUsers || []).length === 0
            ? <p className="adm-muted adm-small">No users yet.</p>
            : (
              <ul className="adm-mini">
                {data.recentUsers.slice(0, 8).map((u) => (
                  <li key={u.id}>
                    <Avatar user={u} />
                    <span className="grow"><strong>{u.name || u.email}</strong>
                      <small>{u.email} · joined {fmtDate(u.createdAt)}</small></span>
                    {u.role !== 'user' && <span className="adm-badge adm-badge--accent">{roleLabel(u.role)}</span>}
                    {u.banned && <span className="adm-badge adm-badge--bad">Banned</span>}
                  </li>
                ))}
              </ul>
            )}
        </section>
        <section className="adm-card">
          <h3>Recent channels</h3>
          {(data.recentChannels || []).length === 0
            ? <p className="adm-muted adm-small">No channels yet.</p>
            : (
              <ul className="adm-mini">
                {data.recentChannels.slice(0, 8).map((c) => (
                  <li key={c.id}>
                    <span className="adm-num">{c.channelNumber ?? '–'}</span>
                    <span className="grow"><strong>{c.name}</strong>
                      <small>by {c.ownerName || '—'} · {fmtDate(c.createdAt)}</small></span>
                    {c.featured && <span className="adm-badge adm-badge--accent">Featured</span>}
                    {c.hiddenFromStore && <span className="adm-badge adm-badge--bad">Hidden</span>}
                  </li>
                ))}
              </ul>
            )}
        </section>
      </div>
    </>
  );
}

function AnalyticsTab({ setError, canExport }) {
  const [insights, setInsights] = useState(null);
  useEffect(() => {
    api('/api/ai/insights').then(setInsights).catch(() => {});
  }, []);
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    setLoading(true);
    api(`/api/admin/analytics?days=${days}`).then(setData).catch(setError)
      .finally(() => setLoading(false));
  }, [days, setError]);
  const playsPerDay = data?.playsPerDay || [];
  const totalPlays = playsPerDay.reduce((n, r) => n + (Number(r.plays) || 0), 0);
  return (
    <>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 18 }}>
        <div className="adm-seg" role="group" aria-label="Analytics range">
          {[7, 30, 90].map((d) => (
            <button key={d} type="button" className={days === d ? 'on' : ''}
              aria-pressed={days === d} onClick={() => setDays(d)}>{d} days</button>
          ))}
        </div>
        {canExport && (
          <button type="button" className="adm-btn adm-btn--sm"
            onClick={() => downloadExport('analytics', setError)}>
            <Icon d={I.download} size={15} /> Export CSV
          </button>
        )}
        {loading && <span className="adm-muted adm-small">Loading…</span>}
      </div>
      {insights && (
        <section className="adm-card">
          <h3>AI insights <small className="adm-muted">(Telnexa AI, built-in)</small></h3>
          <p style={{ margin: '0 0 8px' }}>{insights.summary}</p>
          <ul className="adm-mini">
            {(insights.suggestions || []).map((x, i) => <li key={i}><span className="grow">{x}</span></li>)}
          </ul>
        </section>
      )}
      {data && (
        <>
          <div className="adm-stats">
            <StatCard label="Active users · 7 days" value={fmtNum(data.activeUsers7)} icon={I.users} />
            <StatCard label="Active users · 30 days" value={fmtNum(data.activeUsers30)} icon={I.users} />
            <StatCard label={`Plays · ${days} days`} value={fmtNum(totalPlays)} icon={I.play} />
            <StatCard label="Total watch time" value={fmtWatchTime(data.totalWatchSeconds)} icon={I.clock} />
          </div>
          <div className="adm-two">
            <BarChart title="Plays per day" rows={playsPerDay} valueKey="plays" />
            <BarChart title="Watch time per day" rows={playsPerDay} valueKey="watchSeconds" format={fmtWatchTime} />
            <BarChart title="New users per day" rows={data.newUsersPerDay || []} valueKey="count" />
          </div>
          <div className="adm-two">
            <TopTable title="Top channels" rows={data.topChannels || []} />
            <TopTable title="Top shows" rows={data.topShows || []} nameKey="title" />
          </div>
        </>
      )}
      {!data && !loading && <p className="adm-muted">Analytics unavailable.</p>}
    </>
  );
}

function UsersTab({ setError, setNotice, me, can }) {
  const [selected, setSelected] = useState([]);
  const [q, setQ] = useState('');
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const load = useCallback((query) => {
    setLoading(true);
    api(`/api/admin/users${query ? `?q=${encodeURIComponent(query)}` : ''}`)
      .then((d) => setUsers(asList(d, 'users')))
      .catch(setError)
      .finally(() => setLoading(false));
  }, [setError]);
  useEffect(() => { load(''); }, [load]);
  useEffect(() => {
    const t = setTimeout(() => load(q.trim()), 350);
    return () => clearTimeout(t);
  }, [q, load]);
  const act = async (fn, done) => {
    setError(null); setNotice('');
    try {
      const d = await fn();
      if (d?.approvalRequired) setNotice(d.message);
      else if (done) setNotice(done);
      load(q.trim());
    }
    catch (e) { setError(e); }
  };
  const patch = (u, body, done) => act(
    () => api(`/api/admin/users/${u.id}`, { method: 'PATCH', body }), done);

  return (
    <>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <label className="adm-search" style={{ flex: '1 1 280px' }}>
          <Icon d={I.search} size={16} />
          <input className="adm-input" aria-label="Search users" placeholder="Search name or email…"
            value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        {can('data.export') && (
          <button type="button" className="adm-btn" onClick={() => downloadExport('users', setError)}>
            <Icon d={I.download} size={15} /> Export CSV
          </button>
        )}
      </div>
      {can('bulk.actions') && (
        <BulkBar kind="users" selected={selected} clear={() => setSelected([])}
          setError={setError} setNotice={setNotice} reload={() => load(q.trim())}
          actions={[
            ...(can('users.ban') ? [['ban', 'Ban'], ['unban', 'Unban']] : []),
            ...(can('users.verify') ? [['verify', 'Verify']] : []),
            ...(can('users.delete') ? [['delete', 'Delete']] : []),
          ]} />
      )}
      {loading && users.length === 0 && <div className="adm-skel" />}
      {!loading && users.length === 0 && <p className="adm-muted">No users match{q ? ` “${q}”` : ''}.</p>}
      {users.length > 0 && (
        <div className="adm-table-wrap">
          <table className="adm-table">
            <thead><tr>{can('bulk.actions') && <th aria-label="Select" />}<th>User</th><th>Role</th><th>Status</th><th>Joined</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
            <tbody>
              {users.map((u) => {
                const verified = u.emailVerified ?? u.email_verified;
                const isSelf = me?.user?.id === u.id;
                const isSuper = u.role === 'super_admin' || u.role === 'admin';
                const locked = isSuper && !me?.isSuperAdmin;
                return (
                  <tr key={u.id}>
                    {can('bulk.actions') && (
                      <td><input type="checkbox" aria-label={`Select ${u.email}`}
                        checked={selected.includes(u.id)} disabled={isSuper || isSelf}
                        onChange={(e) => setSelected(e.target.checked
                          ? [...selected, u.id] : selected.filter((x) => x !== u.id))} /></td>
                    )}
                    <td>
                      <span className="adm-person"><Avatar user={u} />
                        <div><strong>{u.name || 'No name'}{isSelf ? ' (you)' : ''}</strong>
                          <small>{u.email}</small></div>
                      </span>
                    </td>
                    <td><span className={`adm-badge ${u.role !== 'user' ? 'adm-badge--accent' : ''}`}>
                      {roleLabel(u.role)}{u.staffPreset ? ` · ${u.staffPreset}` : ''}</span></td>
                    <td>
                      <span className={`adm-badge ${verified ? 'adm-badge--good' : 'adm-badge--amber'}`}>
                        {verified ? 'Verified' : 'Unverified'}</span>{' '}
                      {u.banned && <span className="adm-badge adm-badge--bad">Banned</span>}
                      {u.staffSuspended && <span className="adm-badge adm-badge--bad">Staff suspended</span>}
                      {u.isUploader && <span className="adm-badge adm-badge--accent">Uploader</span>}
                      {u.uploaderStatus === 'pending' && <span className="adm-badge adm-badge--amber">Uploader pending</span>}
                    </td>
                    <td className="adm-muted">{fmtDate(u.createdAt)}</td>
                    <td>
                      <span className="adm-actions">
                        {can('users.verify') && !locked && (
                          <button type="button" className="adm-btn adm-btn--sm"
                            onClick={() => patch(u, { emailVerified: !verified },
                              `${u.email} ${verified ? 'marked unverified' : 'verified'}.`)}>
                            {verified ? 'Unverify' : 'Verify'}
                          </button>
                        )}
                        {can('users.ban') && !locked && (
                          <button type="button" disabled={isSelf}
                            className={`adm-btn adm-btn--sm ${u.banned ? '' : 'adm-btn--danger'}`}
                            onClick={async () => {
                              if (u.banned || await confirmDialog(`Ban ${u.email}? They will not be able to sign in.`)) {
                                patch(u, { banned: !u.banned }, `${u.email} ${u.banned ? 'unbanned' : 'banned'}.`);
                              }
                            }}>{u.banned ? 'Unban' : 'Ban'}</button>
                        )}
                        {me?.isSuperAdmin && !isSelf && u.role === 'user' && (
                          <button type="button" className="adm-btn adm-btn--sm"
                            onClick={() => act(
                              () => api('/api/admin/employees', {
                                method: 'POST', body: { email: u.email, preset: 'support' },
                              }),
                              `${u.email} is now an employee (Support preset). Edit their toggles in Employees.`)}>
                            Make employee
                          </button>
                        )}
                        {me?.isSuperAdmin && !isSelf && (
                          <select className="adm-input" style={{ width: 'auto', minHeight: 32, padding: '4px 30px 4px 10px' }}
                            aria-label={`Role for ${u.email}`}
                            value={isSuper ? 'super_admin' : u.role}
                            onChange={async (e) => {
                              const role = e.target.value;
                              if (await confirmDialog(`Change ${u.email} to ${roleLabel(role)}?`)) {
                                patch(u, { role }, `${u.email} is now ${roleLabel(role)}.`);
                              } else load(q.trim());
                            }}>
                            <option value="user">User</option>
                            <option value="employee">Employee</option>
                            <option value="super_admin">Super admin</option>
                          </select>
                        )}
                        {me?.isSuperAdmin && !isSelf && u.role === 'user' && (
                          u.isUploader ? (
                            <button type="button" className="adm-btn adm-btn--sm"
                              onClick={() => act(
                                () => api(`/api/admin/users/${u.id}/uploader`, { method: 'PATCH', body: { status: 'revoked' } }),
                                `Uploader access removed for ${u.email}.`)}>
                              Revoke uploader
                            </button>
                          ) : (
                            <button type="button" className="adm-btn adm-btn--sm"
                              onClick={() => act(
                                () => api(`/api/admin/users/${u.id}/uploader`, { method: 'PATCH', body: { status: 'approved' } }),
                                `${u.email} is now an uploader — Studio is open for them.`)}>
                              {u.uploaderStatus === 'pending' ? 'Approve uploader' : 'Make uploader'}
                            </button>
                          )
                        )}
                        {can('users.delete') && !locked && !isSuper && (
                          <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" disabled={isSelf}
                            onClick={async () => {
                              if (await confirmDialog(`Permanently delete ${u.email} and their channels? This cannot be undone.`)) {
                                act(() => api(`/api/admin/users/${u.id}`, { method: 'DELETE' }), `${u.email} deleted.`);
                              }
                            }}>Delete</button>
                        )}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function ChannelsTab({ setError, setNotice, can }) {
  const [selected, setSelected] = useState([]);
  const [q, setQ] = useState('');
  const [channels, setChannels] = useState([]);
  const [loading, setLoading] = useState(true);
  const load = useCallback((query) => {
    setLoading(true);
    api(`/api/admin/channels${query ? `?q=${encodeURIComponent(query)}` : ''}`)
      .then((d) => setChannels(asList(d, 'channels')))
      .catch(setError)
      .finally(() => setLoading(false));
  }, [setError]);
  useEffect(() => { load(''); }, [load]);
  useEffect(() => {
    const t = setTimeout(() => load(q.trim()), 350);
    return () => clearTimeout(t);
  }, [q, load]);
  const act = async (fn, done) => {
    setError(null); setNotice('');
    try {
      const d = await fn();
      if (d?.approvalRequired) setNotice(d.message);
      else if (done) setNotice(done);
      load(q.trim());
    }
    catch (e) { setError(e); }
  };
  const patch = (c, body, done) => act(
    () => api(`/api/admin/channels/${c.id}`, { method: 'PATCH', body }), done);

  return (
    <>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <label className="adm-search" style={{ flex: '1 1 280px' }}>
          <Icon d={I.search} size={16} />
          <input className="adm-input" aria-label="Search channels" placeholder="Search channels or owners…"
            value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        {can('data.export') && (
          <button type="button" className="adm-btn" onClick={() => downloadExport('channels', setError)}>
            <Icon d={I.download} size={15} /> Export CSV
          </button>
        )}
      </div>
      {can('bulk.actions') && (
        <BulkBar kind="channels" selected={selected} clear={() => setSelected([])}
          setError={setError} setNotice={setNotice} reload={() => load(q.trim())}
          actions={[
            ...(can('channels.feature') ? [['feature', 'Feature'], ['unfeature', 'Unfeature'], ['hide', 'Hide'], ['unhide', 'Unhide']] : []),
            ...(can('channels.delete') ? [['delete', 'Delete']] : []),
          ]} />
      )}
      {loading && channels.length === 0 && <div className="adm-skel" />}
      {!loading && channels.length === 0 && <p className="adm-muted">No channels match{q ? ` “${q}”` : ''}.</p>}
      {channels.length > 0 && (
        <div className="adm-table-wrap">
          <table className="adm-table">
            <thead><tr>{can('bulk.actions') && <th aria-label="Select" />}<th>Channel</th><th>Owner</th><th>Shows</th><th>Status</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
            <tbody>
              {channels.map((c) => (
                <tr key={c.id}>
                  {can('bulk.actions') && (
                    <td><input type="checkbox" aria-label={`Select ${c.name}`}
                      checked={selected.includes(c.id)}
                      onChange={(e) => setSelected(e.target.checked
                        ? [...selected, c.id] : selected.filter((x) => x !== c.id))} /></td>
                  )}
                  <td>
                    <span className="adm-person">
                      <span className="adm-num">{c.channelNumber ?? '–'}</span>
                      <div><strong>{c.name}</strong>
                        <small>{c.shareCode ? `Code ${c.shareCode}` : ''}</small></div>
                    </span>
                  </td>
                  <td className="adm-muted">{c.ownerName || '—'}</td>
                  <td>{c.showCount ?? '—'}</td>
                  <td>
                    {c.featured && <span className="adm-badge adm-badge--accent">Featured</span>}{' '}
                    {c.hiddenFromStore && <span className="adm-badge adm-badge--bad">Hidden</span>}{' '}
                    <span className="adm-badge">{c.isPublic ? 'Public' : 'Private'}</span>
                  </td>
                  <td>
                    <span className="adm-actions">
                      {can('channels.feature') && (
                        <>
                          <button type="button" className="adm-btn adm-btn--sm"
                            onClick={() => patch(c, { featured: !c.featured },
                              c.featured ? `“${c.name}” unfeatured.` : `“${c.name}” is now featured.`)}>
                            {c.featured ? 'Unfeature' : 'Feature'}
                          </button>
                          <button type="button" className="adm-btn adm-btn--sm"
                            onClick={() => patch(c, { hiddenFromStore: !c.hiddenFromStore },
                              c.hiddenFromStore ? `“${c.name}” visible in Store again.` : `“${c.name}” hidden from Store.`)}>
                            {c.hiddenFromStore ? 'Show in Store' : 'Hide from Store'}
                          </button>
                        </>
                      )}
                      {can('channels.delete') && (
                        <button type="button" className="adm-btn adm-btn--sm adm-btn--danger"
                          onClick={async () => {
                            if (await confirmDialog(`Permanently delete channel “${c.name}”? This cannot be undone.`)) {
                              act(() => api(`/api/admin/channels/${c.id}`, { method: 'DELETE' }), `“${c.name}” deleted.`);
                            }
                          }}>Delete</button>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function AnnouncementsTab({ setError, setNotice }) {
  const [form, setForm] = useState({ title: '', body: '', url: '', target: 'all' });
  const [aiTopic, setAiTopic] = useState('');
  const [aiTone, setAiTone] = useState('friendly');
  const aiWrite = async () => {
    try {
      const d = await api('/api/ai/write', {
        method: 'POST', body: { topic: aiTopic, tone: aiTone, kind: 'announcement' },
      });
      setForm((f) => ({ ...f, title: d.title, body: d.body }));
      setNotice('AI draft filled in — edit it, then send.');
    } catch (e) { setError(e); }
  };
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState([]);
  const submit = async (e) => {
    e.preventDefault();
    if (!await confirmDialog('Send this announcement to everyone with announcements enabled?')) return;
    setBusy(true); setError(null); setNotice('');
    try {
      const payload = { title: form.title.trim(), body: form.body.trim(), target: form.target };
      if (form.url.trim()) payload.url = form.url.trim();
      const d = await api('/api/admin/announcements', { method: 'POST', body: payload });
      if (d.approvalRequired) { setNotice(d.message); return; }
      setSent((s) => [{ ...payload, at: new Date() }, ...s]);
      setForm({ title: '', body: '', url: '', target: 'all' });
      setNotice(`Announcement sent to ${d.recipients ?? 'all'} users.`);
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  return (
    <div className="adm-two">
      <form className="adm-card adm-form" onSubmit={submit}>
        <h3>New announcement</h3>
        <p className="adm-muted adm-small" style={{ margin: 0 }}>
          Sent as a push notification to users who kept announcements on.
          Keep it short — it lands on lock screens.
        </p>
        <label className="adm-label">AI writer — topic
          <input className="adm-input" placeholder="e.g. New Gujarati bhajan channel"
            value={aiTopic} onChange={(e) => setAiTopic(e.target.value)} />
        </label>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <select className="adm-input" style={{ width: 'auto' }} aria-label="AI tone"
            value={aiTone} onChange={(e) => setAiTone(e.target.value)}>
            <option value="friendly">Friendly</option>
            <option value="exciting">Exciting</option>
            <option value="formal">Formal</option>
            <option value="offer">Offer</option>
          </select>
          <button type="button" className="adm-btn" disabled={!aiTopic.trim()} onClick={aiWrite}>
            Write with AI
          </button>
        </div>
        <label className="adm-label">Title
          <input className="adm-input" required maxLength={90} placeholder="e.g. New: featured channels"
            value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </label>
        <label className="adm-label">Message
          <textarea className="adm-input" required rows={4} maxLength={300}
            placeholder="What should everyone know?"
            value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
        </label>
        <label className="adm-label">Audience
          <select className="adm-input" value={form.target}
            onChange={(e) => setForm({ ...form, target: e.target.value })}>
            <option value="all">Everyone</option>
            <option value="new">New users (7 days)</option>
            <option value="verified">Verified users</option>
            <option value="premium">Premium</option>
          </select>
        </label>
        <label className="adm-label">Link (optional)
          <input className="adm-input" placeholder="https://… or /store"
            value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
        </label>
        <button className="adm-btn adm-btn--primary" disabled={busy}>
          {busy ? 'Sending…' : 'Send announcement'}
        </button>
      </form>
      <section className="adm-card">
        <h3>Sent this session</h3>
        {sent.length === 0
          ? <p className="adm-muted adm-small">Nothing sent yet.</p>
          : (
            <ul className="adm-mini">
              {sent.map((a, i) => (
                <li key={i}><span className="grow"><strong>{a.title}</strong>
                  <small>{a.body} · {a.at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</small></span></li>
              ))}
            </ul>
          )}
      </section>
    </div>
  );
}

function AuditTab({ setError }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    api('/api/admin/audit?limit=200')
      .then((d) => setRows(asList(d, 'audit')))
      .catch(setError)
      .finally(() => setLoading(false));
  }, [setError]);
  if (loading) return <div className="adm-skel" />;
  if (!rows.length) return <p className="adm-muted">No staff actions recorded yet.</p>;
  return (
    <div className="adm-table-wrap">
      <table className="adm-table">
        <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id}>
              <td className="adm-muted" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(a.createdAt)}</td>
              <td>{a.actorName || a.actorEmail || '—'}</td>
              <td><span className="adm-badge">{a.action}</span></td>
              <td className="adm-muted">{a.targetType || '—'}</td>
              <td className="adm-muted adm-small" style={{ overflowWrap: 'anywhere' }}>
                {a.details ? JSON.stringify(a.details).slice(0, 160) : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EmployeeEditor({ employee, defs, presets, onClose, onSaved, setError, setNotice }) {
  const [preset, setPreset] = useState(employee.staffPreset || '');
  const [perms, setPerms] = useState(employee.permissions || []);
  const [suspended, setSuspended] = useState(!!employee.staffSuspended);
  const [busy, setBusy] = useState(false);
  const applyPreset = (key) => {
    setPreset(key);
    if (presets?.[key]) setPerms([...presets[key].permissions]);
  };
  const save = async () => {
    setBusy(true); setError(null);
    try {
      await api(`/api/admin/employees/${employee.id}`, {
        method: 'PATCH',
        body: { permissions: perms, preset: preset || null, suspended },
      });
      setNotice(`Permissions updated for ${employee.email} — they apply immediately.`);
      onSaved();
      onClose();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <div className="adm-backdrop" role="dialog" aria-modal="true"
      aria-label={`Edit permissions for ${employee.email}`}
      onClick={onClose}>
      <div className="adm-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="adm-drawer-head">
          <div>
            <h2>{employee.name || employee.email}</h2>
            <p>{employee.email} · toggle exactly which admin features this employee can see and use.</p>
          </div>
          <button type="button" className="adm-icon-btn" aria-label="Close" onClick={onClose}>
            <Icon d={I.x} size={17} />
          </button>
        </div>
        <h4 style={{ margin: '14px 0 10px', fontSize: '.8rem', letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--adm-muted)' }}>
          Start from a preset
        </h4>
        <div className="adm-presets">
          {Object.entries(presets || {}).map(([key, p]) => (
            <button key={key} type="button" className={`adm-preset ${preset === key ? 'on' : ''}`}
              aria-pressed={preset === key} onClick={() => applyPreset(key)}>
              <strong>{p.label}</strong><small>{p.hint}</small>
            </button>
          ))}
        </div>
        <PermissionToggles defs={defs} value={perms}
          onChange={(v) => { setPerms(v); setPreset(''); }} />
        <div className="adm-perm-group">
          <h4>Access</h4>
          <Toggle label="Suspend employee access" hint="They keep their account but lose all admin access until you switch this off"
            checked={suspended} onChange={setSuspended} />
        </div>
        <EmployeeMetaEditor employee={employee} setError={setError}
          setNotice={setNotice} onSaved={onSaved} />
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
          <button type="button" className="adm-btn adm-btn--primary" disabled={busy} onClick={save}>
            {busy ? 'Saving…' : 'Save permissions'}
          </button>
          <button type="button" className="adm-btn" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

function EmployeesTab({ setError, setNotice }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ email: '', preset: 'support' });
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setLoading(true);
    api('/api/admin/employees').then(setData).catch(setError)
      .finally(() => setLoading(false));
  }, [setError]);
  useEffect(load, [load]);
  const act = async (fn, done) => {
    setError(null); setNotice('');
    try { await fn(); if (done) setNotice(done); load(); }
    catch (e) { setError(e); }
  };
  const add = async (e) => {
    e.preventDefault();
    setBusy(true); setError(null); setNotice('');
    try {
      const d = await api('/api/admin/employees', {
        method: 'POST', body: { email: form.email.trim(), preset: form.preset },
      });
      setNotice(d.invited
        ? `Invite created for ${form.email.trim()}${d.emailSent ? ' — invite email sent' : ' — they become an employee when they register with that email'}.`
        : `${form.email.trim()} is now an employee.`);
      setForm({ email: '', preset: 'support' });
      load();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  if (loading && !data) return <div className="adm-skel" />;
  const employees = data?.employees || [];
  const invites = data?.invites || [];
  const superAdmins = data?.superAdmins || [];
  return (
    <>
      <section className="adm-card" style={{ marginBottom: 16 }}>
        <h3>Add an employee</h3>
        <p className="adm-muted adm-small" style={{ marginTop: 0 }}>
          Use the email of an existing account, or invite a new person — when they
          register with that email, their staff access switches on automatically.
          You choose exactly which features they can see with the toggle switches.
        </p>
        <form className="adm-form-row" onSubmit={add}>
          <label className="adm-label">Email
            <input className="adm-input" type="email" required placeholder="employee@example.com"
              value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </label>
          <label className="adm-label">Preset
            <select className="adm-input" value={form.preset}
              onChange={(e) => setForm({ ...form, preset: e.target.value })}>
              {Object.entries(data?.presets || {}).map(([k, p]) => (
                <option key={k} value={k}>{p.label}</option>
              ))}
            </select>
          </label>
          <button className="adm-btn adm-btn--primary" disabled={busy}>
            {busy ? 'Adding…' : 'Add employee'}
          </button>
        </form>
      </section>

      <section className="adm-card" style={{ marginBottom: 16, padding: 0, overflow: 'hidden' }}>
        <h3 style={{ padding: '18px 20px 0' }}>Employees ({employees.length})</h3>
        {employees.length === 0
          ? <p className="adm-muted adm-small" style={{ padding: '0 20px 18px' }}>
              No employees yet. Add your first one above, or use “Make employee” in Users.
            </p>
          : (
            <div style={{ overflowX: 'auto' }}>
              <table className="adm-table" style={{ minWidth: 640 }}>
                <thead><tr><th>Employee</th><th>Preset</th><th>Features</th><th>Last active</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
                <tbody>
                  {employees.map((u) => (
                    <tr key={u.id}>
                      <td>
                        <span className="adm-person"><Avatar user={u} />
                          <div><strong>{u.name || 'No name'}</strong><small>{u.email}</small></div>
                        </span>
                      </td>
                      <td>{u.staffPreset
                        ? <span className="adm-badge adm-badge--accent">{data.presets?.[u.staffPreset]?.label || u.staffPreset}</span>
                        : <span className="adm-badge">Custom</span>}
                        {u.staffSuspended && <> <span className="adm-badge adm-badge--bad">Suspended</span></>}
                      </td>
                      <td>{(u.permissions || []).length} of {(data.permissionDefs || []).length} on</td>
                      <td className="adm-muted">{u.lastActiveAt ? fmtDateTime(u.lastActiveAt) : '—'}</td>
                      <td>
                        <span className="adm-actions">
                          <button type="button" className="adm-btn adm-btn--sm adm-btn--primary"
                            onClick={() => setEditing(u)}>Permissions</button>
                          <button type="button" className="adm-btn adm-btn--sm"
                            onClick={() => act(
                              () => api(`/api/admin/employees/${u.id}`, {
                                method: 'PATCH', body: { suspended: !u.staffSuspended },
                              }),
                              u.staffSuspended ? `${u.email} access restored.` : `${u.email} staff access suspended.`)}>
                            {u.staffSuspended ? 'Restore' : 'Suspend'}
                          </button>
                          <button type="button" className="adm-btn adm-btn--sm adm-btn--danger"
                            onClick={async () => {
                              if (await confirmDialog(`Remove ${u.email} as an employee? Their account stays as a normal user.`)) {
                                act(() => api(`/api/admin/employees/${u.id}`, { method: 'DELETE' }),
                                  `${u.email} is no longer an employee.`);
                              }
                            }}>Remove</button>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </section>

      {invites.length > 0 && (
        <section className="adm-card" style={{ marginBottom: 16 }}>
          <h3>Pending invites ({invites.length})</h3>
          <ul className="adm-mini">
            {invites.map((inv) => (
              <li key={inv.id}>
                <span className="adm-avatar"><Icon d={I.mail} size={16} /></span>
                <span className="grow"><strong>{inv.email}</strong>
                  <small>Invited {fmtDate(inv.createdAt)}
                    {inv.preset ? ` · ${data.presets?.[inv.preset]?.label || inv.preset}` : ''}
                    {' · becomes employee on registration'}</small></span>
                <button type="button" className="adm-btn adm-btn--sm adm-btn--danger"
                  onClick={() => act(
                    () => api(`/api/admin/employees/${inv.id}`, { method: 'DELETE' }),
                    `Invite for ${inv.email} cancelled.`)}>
                  Cancel invite
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="adm-card">
        <h3>Super admins ({superAdmins.length})</h3>
        <p className="adm-muted adm-small" style={{ marginTop: 0 }}>
          Full access, including managing employees. Super admins come from
          ADMIN_EMAILS on the server or promotion in Users.
        </p>
        <ul className="adm-mini">
          {superAdmins.map((u) => (
            <li key={u.id}>
              <Avatar user={u} />
              <span className="grow"><strong>{u.name || u.email}</strong><small>{u.email}</small></span>
              <span className="adm-badge adm-badge--accent">Super admin</span>
            </li>
          ))}
        </ul>
      </section>

      {editing && (
        <EmployeeEditor employee={editing} defs={data.permissionDefs} presets={data.presets}
          onClose={() => setEditing(null)} onSaved={load}
          setError={setError} setNotice={setNotice} />
      )}
    </>
  );
}

/** Owner mini-panel used in Studio (main app theme, unchanged). */
export function ChannelStats({ channelId }) {
  const [stats, setStats] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!channelId) return undefined;
    let cancelled = false;
    setStats(null); setFailed(false);
    api(`/api/channels/${channelId}/stats`)
      .then((d) => { if (!cancelled) setStats(d.stats || d); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [channelId]);
  if (failed) return null;
  if (!stats) return <div className="skeleton skeleton-row channel-stats-skeleton" aria-hidden="true" />;
  const topShows = stats.topShows || [];
  const playsPerDay = stats.playsPerDay || [];
  const max = Math.max(1, ...playsPerDay.map((r) => Number(r.plays) || 0));
  return (
    <section className="channel-stats" aria-label="Channel stats">
      <h3>Channel stats</h3>
      <div className="channel-stats-grid">
        <span><strong>{fmtNum(stats.views ?? stats.plays)}</strong><small>Views</small></span>
        <span><strong>{fmtWatchTime(stats.watchSeconds)}</strong><small>Watch time</small></span>
        <span><strong>{fmtNum(stats.subscribers)}</strong><small>Subscribers</small></span>
      </div>
      {playsPerDay.length > 0 && (
        <div className="channel-stats-bars" role="img" aria-label="Plays per day">
          {playsPerDay.slice(-14).map((r, i) => (
            <i key={r.day || i} title={`${dayLabel(r.day)}: ${fmtNum(r.plays)} plays`}
              style={{ height: `${Math.max(6, Math.round(((Number(r.plays) || 0) / max) * 100))}%` }} />
          ))}
        </div>
      )}
      {topShows.length > 0 && (
        <ul className="admin-mini-list channel-stats-top">
          {topShows.slice(0, 4).map((s, i) => (
            <li key={s.id || i}>
              <span className="guide-num">{i + 1}</span>
              <span className="guide-name">{s.title || s.name}
                <small>{fmtNum(s.plays ?? s.views)} plays · {fmtWatchTime(s.watchSeconds)}</small></span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const SECTIONS = [
  // [id, label, icon, permission|null=super only, group]
  ['overview', 'Overview', I.home, 'overview.view', 'Dashboard'],
  ['live', 'Live dashboard', I.eye, 'live.view', 'Dashboard'],
  ['analytics', 'Analytics', I.chart, 'analytics.view', 'Dashboard'],
  ['advanced', 'Advanced analytics', I.chart, 'analytics.advanced', 'Dashboard'],
  ['users', 'Users', I.users, 'users.view', 'People'],
  ['employees', 'Employees', I.briefcase, null, 'People'],
  ['ai-team', 'AI TEAM', I.briefcase, 'ai_team.view', 'People'],
  ['roles', 'Custom roles', I.shield, 'roles.manage', 'People'],
  ['activity', 'Employee activity', I.clock, 'activity.view', 'People'],
  ['tasks', 'Tasks', I.list, 'tasks.view', 'People'],
  ['attendance', 'Attendance', I.clock, 'attendance.view', 'People'],
  ['performance', 'Performance', I.chart, 'performance.view', 'People'],
  ['myprofile', 'My profile & ID', I.users, 'staffprofile.view', 'People'],
  ['staffprofiles', 'Employee profiles', I.users, 'staffprofile.view', 'People'],
  ['leave', 'Leave', I.clock, 'leave.manage', 'People'],
  ['rota', 'Shift rota', I.list, 'rota.view', 'People'],
  ['onboarding', 'Onboarding', I.list, 'onboarding.view', 'People'],
  ['attendance-control', 'Attendance control', I.clock, 'attendance.manage', 'People'],
  ['billing', 'Premium & billing', I.chart, 'billing.view', 'Money'],
  ['promo', 'Promo codes', I.mega, 'promo.manage', 'Money'],
  ['payroll', 'Payroll', I.chart, 'payroll.view', 'Money'],
  ['channels', 'Channels', I.tv, 'channels.view', 'Content'],
  ['announcements', 'Announcements', I.mega, 'announcements.send', 'Communication'],
  ['scheduled', 'Scheduled', I.clock, 'announcements.schedule', 'Communication'],
  ['banners', 'Banners & notices', I.mega, 'banners.manage', 'Communication'],
  ['chat', 'Internal chat', I.mail, 'chat.use', 'Communication'],
  ['offers', 'Homepage offers', I.mega, 'offers.manage', 'Communication'],
  ['ads', 'Ad campaigns', I.mega, 'ads.manage', 'Money'],
  ['cricket', 'Live Score', I.tv, 'cricket.manage', 'Content'],
  ['kb', 'Knowledge base', I.list, 'kb.view', 'Communication'],
  ['meetings', 'Meetings', I.clock, 'meetings.view', 'Communication'],
  ['files', 'Staff files', I.list, 'files.view', 'Communication'],
  ['approvals', 'Approvals & problems', I.shield, 'approvals.view', 'System'],
  ['alerts', 'Alerts', I.mega, 'alerts.view', 'System'],
  ['settings', 'Global settings', I.shield, 'settings.manage', 'System'],
  ['flags', 'Feature flags', I.list, 'flags.manage', 'System'],
  ['security', 'IP / device security', I.shield, 'security.manage', 'System'],
  ['health', 'System health', I.eye, 'health.view', 'System'],
  ['audit', 'Audit log', I.list, 'audit.view', 'System'],
  ['versions', 'Versions', I.list, 'health.view', 'System'],
  ['bills', 'Bills', I.list, 'bills.manage', 'Money'],
  ['finance', 'Finance', I.chart, 'finance.manage', 'Money'],
];
const TITLES = {
  overview: ['Overview', 'Headline numbers for the whole box.'],
  live: ['Live dashboard', 'Online now, watching now, live activity.'],
  analytics: ['Analytics', 'Plays, watch time and growth.'],
  advanced: ['Advanced analytics', 'Retention, funnel, searches, devices and countries.'],
  users: ['Users', 'Accounts, verification and bans.'],
  employees: ['Employees', 'Staff access with per-feature toggle switches.'],
  'ai-team': ['AI TEAM', '8 AI employees operate Telnexa — major actions wait for your approval.'],
  roles: ['Custom roles', 'Build roles once, assign them to employees.'],
  activity: ['Employee activity', 'Who is online and what staff have done.'],
  tasks: ['Tasks', 'Assign work, track progress and deadlines.'],
  attendance: ['Attendance', 'Clock in/out, breaks and timesheets.'],
  performance: ['Performance', 'Per-employee weekly and monthly reports.'],
  channels: ['Channels', 'Feature, hide or remove channels.'],
  announcements: ['Announcements', 'Message your audience.'],
  scheduled: ['Scheduled announcements', 'Timed and recurring announcements.'],
  banners: ['Banners & notices', 'Homepage banners and maintenance notice.'],
  chat: ['Internal chat', 'Staff-only channels and direct messages.'],
  approvals: ['Approvals & problems', 'Major actions wait here for approval.'],
  alerts: ['Alerts', 'Spikes, failures and things needing attention.'],
  settings: ['Global settings', 'User-side settings and features for everyone.'],
  flags: ['Feature flags', 'Turn features on/off, maintenance mode.'],
  security: ['IP / device security', 'Allowed IPs and trusted devices.'],
  health: ['System health', 'Server, database, email, push and API status.'],
  audit: ['Audit log', 'Every staff action, recorded.'],
  myprofile: ['My profile & ID', 'Your employee profile, ID card and face registration.'],
  staffprofiles: ['Employee profiles', 'Departments, managers, joining dates and ID cards.'],
  leave: ['Leave', 'Apply for leave, approvals, balances and holidays.'],
  rota: ['Shift rota', 'Weekly shifts, swap requests and understaffed warnings.'],
  onboarding: ['Onboarding', 'New-employee checklists, documents and sign-off.'],
  'attendance-control': ['Attendance control', 'Manage any staff attendance, fix records, face and bypass.'],
  billing: ['Premium & billing', 'Premium users, Stripe checkout and invoices.'],
  promo: ['Promo codes', 'Premium days, % off and ad-free days (ADFREE3) codes with campaign usage.'],
  payroll: ['Payroll', 'Monthly payslips from attendance, overtime and rates.'],
  ads: ['Ad campaigns','Advertiser applications, payment status, pause/reject.'],
  cricket: ['Live Score','Any sport — manual realtime scores, optional licensed API.'],
  offers: ['Homepage offers', 'Ads, offers and announcements on the user homepage.'],
  kb: ['Knowledge base', 'Staff articles, categories, tags and search.'],
  meetings: ['Meetings', 'Book meetings, minutes and action items that become tasks.'],
  files: ['Staff files', 'Drive-style folders & files — blank permission = all staff can view.'],
};

export default function AdminPanel({ user }) {
  const [params, setParams] = useSearchParams();
  const [me, setMe] = useState(null);
  const [meState, setMeState] = useState('loading'); // loading | ok | denied | network
  const [error, setError] = useState(null);
  const [retryKey, setRetryKey] = useState(0);
  const [notice, setNotice] = useState('');
  const [clockStatus, setClockStatus] = useState(null);

  useEffect(() => {
    if (!user) { setMeState('denied'); return undefined; }
    let cancelled = false;
    api('/api/admin/me')
      .then((d) => { if (!cancelled) { setMe(d); setMeState('ok'); } })
      .catch((e) => {
        if (cancelled) return;
        // A network failure is NOT "no staff access" — say so + retry.
        setMeState(e && e.code === 'network' ? 'network' : 'denied');
      });
    return () => { cancelled = true; };
  }, [user?.id, retryKey]); // eslint-disable-line

  // v9 clock-in gate: employees clock in (face scan) before staff access.
  useEffect(() => {
    if (meState !== 'ok' || !me || me.isSuperAdmin) { setClockStatus(null); return; }
    let cancelled = false;
    api('/api/admin/v9/clock-status')
      .then((d) => { if (!cancelled) setClockStatus(d); })
      .catch(() => { if (!cancelled) setClockStatus(null); });
    return () => { cancelled = true; };
  }, [meState, me?.user?.id, retryKey]); // eslint-disable-line

  if (params.get('join')) {
    return <Navigate to={`/studio?join=${encodeURIComponent(params.get('join'))}`} replace />;
  }
  if (!user) {
    return (
      <div className="adm">
        <main className="adm-auth">
          <div className="adm-auth-card">
            <span className="adm-brand-mark" style={{ width: 46, height: 46, borderRadius: 12 }}>
              <Icon d={I.shield} size={24} />
            </span>
            <h1>Telnexa Admin</h1>
            <p>Login with a staff account to open the admin panel.</p>
            <Link className="adm-btn adm-btn--primary" style={{ width: '100%' }}
              to="/login?next=%2Fadmin">Login</Link>
            <Link to="/">Back to Telnexa</Link>
          </div>
        </main>
      </div>
    );
  }
  if (meState === 'loading') {
    return (
      <div className="adm">
        <main className="adm-main" style={{ paddingTop: 48 }}>
          <div className="adm-skel" /><div className="adm-skel" />
        </main>
      </div>
    );
  }
  if (meState === 'network') {
    return (
      <div className="adm">
        <main className="adm-auth">
          <div className="adm-auth-card">
            <span className="adm-brand-mark" style={{ width: 46, height: 46, borderRadius: 12 }}>
              <Icon d={I.shield} size={24} />
            </span>
            <h1>Couldn't reach the server</h1>
            <p>The Telnexa backend may be waking up or restarting.
              Wait a few seconds, then retry.</p>
            <button type="button" className="adm-btn adm-btn--primary" style={{ width: '100%' }}
              onClick={() => { setMeState('loading'); setRetryKey((k) => k + 1); }}>
              Retry
            </button>
            <Link to="/">Back to Telnexa</Link>
          </div>
        </main>
      </div>
    );
  }
  if (meState === 'denied' || !me) {
    return (
      <div className="adm">
        <main className="adm-auth">
          <div className="adm-auth-card">
            <span className="adm-brand-mark" style={{ width: 46, height: 46, borderRadius: 12 }}>
              <Icon d={I.shield} size={24} />
            </span>
            <p className="adm-eyebrow">403 · Staff only</p>
            <h1>This area is for staff</h1>
            <p>Your account ({user.email}) does not have staff access, so the
              admin panel is not available. Your channels live in Studio.</p>
            <Link className="adm-btn adm-btn--primary" style={{ width: '100%' }} to="/studio">
              Open Studio
            </Link>
            <Link to="/">Go home</Link>
          </div>
        </main>
      </div>
    );
  }

  if (!me.isSuperAdmin && clockStatus?.clockInRequired && !clockStatus.clockedIn) {
    return (
      <ClockGate me={me} onClockedIn={() => {
        setClockStatus(null); setRetryKey((k) => k + 1);
      }} />
    );
  }

  const can = (key) => me.isSuperAdmin || (me.permissions || []).includes(key);
  const sectionVisible = ([id, , , perm]) => {
    if (!perm) return me.isSuperAdmin;
    if (id === 'approvals') return can('approvals.view') || can('approvals.decide') || can('problems.report');
    if (id === 'scheduled') return can('announcements.schedule') || can('announcements.send');
    if (id === 'attendance') return can('attendance.view') || can('attendance.manage');
    if (id === 'live') return can('live.view') || can('overview.view');
    if (id === 'settings') return can('settings.manage') || can('flags.manage');
    if (id === 'banners') return can('banners.manage') || can('offers.manage');
    if (id === 'kb') return can('kb.view') || can('kb.edit');
    if (id === 'billing') return can('billing.view') || can('billing.manage');
    if (id === 'staffprofiles') return can('staffprofile.view') || can('staffprofile.manage');
    // Own-data sections are visible to every staff member; the server
    // still gates the manage actions inside them.
    if (['myprofile', 'leave', 'rota', 'onboarding', 'meetings', 'payroll'].includes(id)) return true;
    return can(perm);
  };
  const sections = SECTIONS.filter(sectionVisible);
  const wanted = params.get('tab');
  const tab = sections.some(([id]) => id === wanted) ? wanted : (sections[0]?.[0] || 'overview');
  const go = (id) => { setError(null); setNotice(''); setParams(id === 'overview' ? {} : { tab: id }); };
  const [title, subtitle] = TITLES[tab] || TITLES.overview;

  const groups = [];
  for (const section of sections) {
    let g = groups.find((x) => x.name === section[4]);
    if (!g) { g = { name: section[4], items: [] }; groups.push(g); }
    g.items.push(section);
  }
  const nav = (
    <>
      {groups.map((g) => (
        <div key={g.name} className="adm-nav-group">
          <p>{g.name}</p>
          {g.items.map(([id, label, icon]) => (
            <button key={id} type="button" className={tab === id ? 'on' : ''}
              aria-current={tab === id ? 'page' : undefined} onClick={() => go(id)}>
              <Icon d={icon} size={17} />{label}
            </button>
          ))}
        </div>
      ))}
    </>
  );

  return (
    <div className="adm">
      <div className="adm-layout">
        <aside className="adm-side">
          <div className="adm-brand">
            <span className="adm-brand-mark"><img src="/telnexa-icon.png" alt="" style={{ width: 26, height: 26, borderRadius: 7 }} /></span>
            <span><strong>Telnexa</strong><small>Admin</small></span>
          </div>
          <nav className="adm-nav" aria-label="Admin sections">{nav}</nav>
          <div className="adm-side-foot">
            <div className="adm-side-user">
              <Avatar user={me.user} />
              <div>
                <strong>{me.user.name || me.user.email}</strong>
                <small>{me.user?.staffRoleLabel || (me.isSuperAdmin ? 'Super admin' : me.user?.staffPreset === 'manager' ? 'Manager' : 'Employee')}</small>
              </div>
            </div>
            <FaceClockButton setError={setError} setNotice={setNotice} />
            <Link className="adm-back" to="/"><Icon d={I.back} size={16} /> Back to app</Link>
          </div>
        </aside>

        <div style={{ minWidth: 0 }}>
          <header className="adm-mobilebar">
            <div className="adm-mobilebar-top">
              <span className="adm-brand" style={{ padding: 0 }}>
                <span className="adm-brand-mark"><img src="/telnexa-icon.png" alt="" style={{ width: 26, height: 26, borderRadius: 7 }} /></span>
                <span><strong>Telnexa</strong><small>Admin</small></span>
              </span>
              <Link className="adm-back" to="/"><Icon d={I.back} size={15} /> App</Link>
            </div>
            <nav className="adm-tabs" aria-label="Admin sections">{nav}</nav>
          </header>

          <main className="adm-main" key={`${tab}-${retryKey}`}>
            <div className="adm-head">
              <div>
                <p className="adm-eyebrow">{me.user?.staffRoleLabel || (me.isSuperAdmin ? 'Super admin' : 'Employee')}{clockStatus?.bypassExpiresAt ? ` · bypass until ${new Date(clockStatus.bypassExpiresAt).toLocaleString('en-GB')}` : ''}</p>
                <h1>{title}</h1>
                <p>{subtitle}</p>
              </div>
              <Link className="adm-btn" to="/studio">Open Studio</Link>
            </div>
            {error && (
              <p className="adm-banner adm-banner--error" role="alert">
                {error.message || String(error)}{' '}
                <button type="button" className="adm-btn" style={{ marginLeft: 8 }}
                  onClick={() => { setError(null); setRetryKey((k) => k + 1); }}>
                  Retry
                </button>
              </p>
            )}
            {notice && <p className="adm-banner adm-banner--ok" role="status">{notice}</p>}
            {sections.length === 0 && (
              <section className="adm-card">
                <h3>No features enabled yet</h3>
                <p className="adm-muted" style={{ margin: 0 }}>
                  Your employee account has no admin features switched on.
                  Ask a super admin to enable some in Admin → Employees.
                </p>
              </section>
            )}
            {tab === 'overview' && can('overview.view') && <OverviewTab setError={setError} />}
            {tab === 'analytics' && can('analytics.view') && (
              <AnalyticsTab setError={setError} canExport={can('data.export')} />
            )}
            {tab === 'users' && can('users.view') && (
              <UsersTab setError={setError} setNotice={setNotice} me={me} can={can} />
            )}
            {tab === 'channels' && can('channels.view') && (
              <>
                <ChannelsTab setError={setError} setNotice={setNotice} can={can} />
                <AdminChannelHealth setError={setError} />
              </>
            )}
            {tab === 'employees' && me.isSuperAdmin && (
              <EmployeesTab setError={setError} setNotice={setNotice} />
            )}
            {tab === 'announcements' && can('announcements.send') && (
              <AnnouncementsTab setError={setError} setNotice={setNotice} />
            )}
            {tab === 'audit' && can('audit.view') && <AuditTab setError={setError} />}
            {tab === 'live' && (can('live.view') || can('overview.view')) && <LiveTab setError={setError} setNotice={setNotice} can={can} />}
            {tab === 'advanced' && can('analytics.advanced') && <AdvancedAnalyticsTab setError={setError} />}
            {tab === 'roles' && can('roles.manage') && <RolesTab setError={setError} setNotice={setNotice} />}
            {tab === 'activity' && can('activity.view') && <ActivityTab setError={setError} />}
            {tab === 'tasks' && can('tasks.view') && <TasksTab setError={setError} setNotice={setNotice} can={can} me={me} />}
            {tab === 'attendance' && (can('attendance.view') || can('attendance.manage')) && <AttendanceTab setError={setError} setNotice={setNotice} can={can} />}
            {tab === 'performance' && can('performance.view') && <PerformanceTab setError={setError} />}
            {tab === 'scheduled' && (can('announcements.schedule') || can('announcements.send')) && <ScheduledTab setError={setError} setNotice={setNotice} />}
            {tab === 'banners' && (can('banners.manage') || can('offers.manage')) && <BannersTab setError={setError} setNotice={setNotice} />}
            {tab === 'chat' && can('chat.use') && <ChatTab setError={setError} me={me} />}
            {tab === 'approvals' && (can('approvals.view') || can('approvals.decide') || can('problems.report')) && <ApprovalsTab setError={setError} setNotice={setNotice} can={can} />}
            {tab === 'alerts' && can('alerts.view') && <AlertsTab setError={setError} setNotice={setNotice} me={me} />}
            {tab === 'settings' && <GlobalSettingsTab setError={setError} setNotice={setNotice} can={can} />}
            {tab === 'flags' && can('flags.manage') && <FlagsTab setError={setError} setNotice={setNotice} can={can} />}
            {tab === 'security' && can('security.manage') && <SecurityTab setError={setError} setNotice={setNotice} />}
            {tab === 'health' && can('health.view') && <HealthTab setError={setError} />}
            {tab === 'myprofile' && <MyProfileTab setError={setError} setNotice={setNotice} me={me} />}
            {tab === 'staffprofiles' && (can('staffprofile.view') || can('staffprofile.manage')) && <StaffProfilesTab setError={setError} setNotice={setNotice} can={can} />}
            {tab === 'leave' && <LeaveTab setError={setError} setNotice={setNotice} />}
            {tab === 'rota' && (
              <>
                <RotaTab setError={setError} setNotice={setNotice} me={me} />
                {(me.isSuperAdmin || can('rota.ai') || can('rota.manage')) && (
                  <AiSchedulerAdmin setError={setError} setNotice={setNotice} />
                )}
                <AvailabilityEditor setError={setError} setNotice={setNotice} />
              </>
            )}
            {tab === 'onboarding' && <OnboardingTab setError={setError} setNotice={setNotice} me={me} />}
            {tab === 'attendance-control' && can('attendance.manage') && <AttendanceControlTab setError={setError} setNotice={setNotice} />}
            {tab === 'billing' && (can('billing.view') || can('billing.manage')) && <BillingTab setError={setError} setNotice={setNotice} can={can} />}
            {tab === 'promo' && can('promo.manage') && <PromoTab setError={setError} setNotice={setNotice} />}
            {tab === 'payroll' && <PayrollTab setError={setError} setNotice={setNotice} can={can} />}
            {tab === 'offers' && can('offers.manage') && <OffersTab setError={setError} setNotice={setNotice} />}
            {tab === 'ads' && can('ads.manage') && <AdsAdmin />}
            {tab === 'ai-team' && can('ai_team.view') && <AiTeamTab setError={setError} setNotice={setNotice} can={can} />}
            {tab === 'cricket' && can('cricket.manage') && <CricketAdmin />}
            {tab === 'kb' && (can('kb.view') || can('kb.edit')) && <KbTab setError={setError} setNotice={setNotice} can={can} />}
            {tab === 'meetings' && <MeetingsTab setError={setError} setNotice={setNotice} />}
            {tab === 'files' && (can('files.view') || can('files.manage')) && <FilesTab setError={setError} setNotice={setNotice} me={me} />}
            {tab === 'versions' && can('health.view') && <VersionsAdmin />}
            {tab === 'bills' && can('bills.manage') && <BillsAdmin />}
            {tab === 'finance' && can('finance.manage') && <FinanceAdmin />}
          </main>
        </div>
      </div>
    </div>
  );
}
