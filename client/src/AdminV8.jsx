import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { confirmDialog, promptDialog } from './confirmDialog.jsx';
import { api, API_BASE, getToken, getSocket } from './api.js';
import { fmtNum } from './v6.js';
import { AttachmentField, AttachmentList, FaceClockButton } from './AdminV9.jsx';
import { SlowQueriesCard } from './V1146.jsx';

/** v8 advanced admin sections (white theme, adm-* classes). */
const fmtDT = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
}) : '—');
const fmtH = (sec) => `${Math.floor((sec || 0) / 3600)}h ${Math.round(((sec || 0) % 3600) / 60)}m`;
const Avatar = ({ user }) => (
  <span className="adm-avatar">{(user?.name || user?.email || '?').slice(0, 1).toUpperCase()}</span>
);
function Toggle({ checked, onChange, label, hint }) {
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
  const set = (key, on) => onChange(on ? [...new Set([...value, key])] : value.filter((k) => k !== key));
  return (
    <div>{groups.map((g) => (
      <div key={g.name} className="adm-perm-group"><h4>{g.name}</h4>
        {g.items.map((d) => (
          <Toggle key={d.key} label={d.label} hint={d.hint}
            checked={value.includes(d.key)} onChange={(on) => set(d.key, on)} />
        ))}
      </div>
    ))}</div>
  );
}
async function downloadCsv(path, name, setError) {
  try {
    const res = await fetch(`${API_BASE}${path}`, { headers: { Authorization: `Bearer ${getToken()}` } });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      throw new Error(d.message || d.error || `Export failed (${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = name; a.click();
    URL.revokeObjectURL(url);
  } catch (e) { setError(e); }
}
const useLoad = (path, setError, deps = []) => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(() => {
    setLoading(true);
    return api(path).then(setData).catch(setError).finally(() => setLoading(false));
  }, [path]); // eslint-disable-line
  useEffect(() => { reload(); }, [reload, ...deps]); // eslint-disable-line
  return { data, loading, reload, setData };
};

/* ---------- 19 Live dashboard + 21 widgets ---------- */
export function LiveTab({ setError, setNotice, can }) {
  const { data, reload } = useLoad('/api/admin/live', setError);
  const [layout, setLayout] = useState([]);
  const [widgets, setWidgets] = useState([]);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) reload(); }, 30000); // v11.4.5: 15s->30s + hidden pause
    api('/api/admin/dashboard-layout').then((d) => { setLayout(d.layout); setWidgets(d.widgets); }).catch(() => {});
    return () => clearInterval(t);
  }, [reload]);
  if (!data) return <div className="adm-skel" />;
  const label = (k) => widgets.find((w) => w.key === k)?.label || k;
  const move = (i, dir) => {
    const next = [...layout]; const j = i + dir;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]]; setLayout(next);
  };
  const saveLayout = async () => {
    try {
      await api('/api/admin/dashboard-layout', { method: 'PUT', body: { layout } });
      setEditing(false); setNotice('Dashboard layout saved.');
    } catch (e) { setError(e); }
  };
  const maxViewers = Math.max(1, ...(data.viewersChart || []).map((r) => r.viewers));
  const widgetBody = {
    live: (
      <div className="adm-stats">
        <div className="adm-stat"><strong>{fmtNum(data.onlineNow)}</strong><span>Online now</span></div>
        <div className="adm-stat"><strong>{fmtNum(data.watchingNow)}</strong><span>Watching now</span></div>
        <div className="adm-stat"><strong>{fmtNum(data.onlineStaff)}</strong><span>Staff online</span></div>
      </div>
    ),
    totals: (
      <div className="adm-stats">
        {[['Users', data.totals?.users], ['Channels', data.totals?.channels],
          ['Shows', data.totals?.shows], ['Store channels', data.totals?.storeChannels]]
          .map(([l, v]) => <div key={l} className="adm-stat"><strong>{fmtNum(v)}</strong><span>{l}</span></div>)}
      </div>
    ),
    signups: <p className="adm-big-num">{fmtNum(data.signupsToday)} <small>signups today</small></p>,
    watching: (data.watchingByChannel || []).length ? (
      <ul className="adm-mini">{data.watchingByChannel.map((c) => (
        <li key={c.channelId}><span className="grow"><strong>{c.name}</strong></span>
          <span className="adm-badge adm-badge--accent">{c.viewers} watching</span></li>
      ))}</ul>
    ) : <p className="adm-muted adm-small">Nobody watching right now.</p>,
    activity: (
      <ul className="adm-mini">{(data.activity || []).slice(0, 8).map((a) => (
        <li key={a.id}><span className="grow"><strong>{a.actorName}</strong>
          <small>{a.action} · {fmtDT(a.createdAt)}</small></span></li>
      ))}</ul>
    ),
    tasks: <p className="adm-big-num">{fmtNum(data.overdueTasks)} <small>overdue tasks</small></p>,
    approvals: <p className="adm-big-num">{fmtNum(data.pendingApprovals)} <small>pending approvals</small></p>,
    alerts: <p className="adm-big-num">{fmtNum(data.openAlerts)} <small>open alerts</small></p>,
  };
  return (
    <>
      <div className="adm-toolbar">
        <span className="adm-live-dot" /> Live · auto-refreshes every 15s
        <span className="grow" />
        <button type="button" className="adm-btn" onClick={reload}>Refresh</button>
        <button type="button" className="adm-btn" onClick={() => setEditing(!editing)}>
          {editing ? 'Close' : 'Customise widgets'}
        </button>
      </div>
      {editing && (
        <section className="adm-card">
          <h3>Your dashboard widgets</h3>
          <p className="adm-muted adm-small">Reorder with ↑ ↓ (or drag on desktop), hide what you do not need. Saved per staff account.</p>
          {layout.map((w, i) => (
            <div key={w.key} className="adm-widget-row" draggable
              onDragStart={(e) => e.dataTransfer.setData('text/plain', String(i))}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                const from = Number(e.dataTransfer.getData('text/plain'));
                const next = [...layout]; const [item] = next.splice(from, 1);
                next.splice(i, 0, item); setLayout(next);
              }}>
              <span className="grow">{label(w.key)}</span>
              <button type="button" className="adm-btn adm-btn--sm" onClick={() => move(i, -1)}>↑</button>
              <button type="button" className="adm-btn adm-btn--sm" onClick={() => move(i, 1)}>↓</button>
              <Toggle label="Show" checked={!w.hidden} onChange={(on) => setLayout(
                layout.map((x) => (x.key === w.key ? { ...x, hidden: !on } : x)))} />
            </div>
          ))}
          <button type="button" className="adm-btn adm-btn--primary" onClick={saveLayout}>Save layout</button>
        </section>
      )}
      <div className="adm-widget-grid">
        {(layout.length ? layout : Object.keys(widgetBody).map((key) => ({ key })))
          .filter((w) => !w.hidden && widgetBody[w.key])
          .map((w) => (
            <section key={w.key} className="adm-card"><h3>{label(w.key)}</h3>{widgetBody[w.key]}</section>
          ))}
      </div>
      <section className="adm-card">
        <h3>Viewers — last 12 hours</h3>
        <div className="adm-bars">{(data.viewersChart || []).map((r, i) => (
          <div key={i} className="adm-bar-col" title={`${fmtDT(r.hour)}: ${r.viewers}`}>
            <span className="adm-bar-track"><i style={{ height: `${Math.max(r.viewers ? 6 : 0, (r.viewers / maxViewers) * 100)}%` }} /></span>
            <span className="adm-bar-label">{new Date(r.hour).getHours()}:00</span>
          </div>
        ))}</div>
      </section>
      {can('alerts.view') && data.openAlerts > 0 && (
        <p className="adm-banner adm-banner--error">{data.openAlerts} open alert(s) — see System → Alerts.</p>
      )}
    </>
  );
}

/* ---------- 3 Employee activity ---------- */
export function ActivityTab({ setError }) {
  const { data, reload } = useLoad('/api/admin/activity', setError);
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) reload(); }, 30000); return () => clearInterval(t); }, [reload]);
  if (!data) return <div className="adm-skel" />;
  return (
    <div className="adm-two">
      <section className="adm-card">
        <h3>Staff</h3>
        <ul className="adm-mini">{data.employees.map((u) => (
          <li key={u.id}><Avatar user={u} />
            <span className="grow"><strong>{u.name || u.email}</strong>
              <small>{u.email} · last login {fmtDT(u.lastLoginAt)} · {u.actionsToday} actions today · {u.actionsWeek} this week</small></span>
            <span className={`adm-badge ${u.online ? 'adm-badge--ok' : ''}`}>{u.online ? 'Online' : 'Offline'}</span>
          </li>
        ))}</ul>
      </section>
      <section className="adm-card">
        <h3>Recent staff actions</h3>
        <ul className="adm-mini">{data.feed.slice(0, 20).map((a) => (
          <li key={a.id}><span className="grow"><strong>{a.actorName}</strong>
            <small>{a.action}{a.targetType ? ` · ${a.targetType}` : ''} · {fmtDT(a.createdAt)}</small></span></li>
        ))}</ul>
      </section>
    </div>
  );
}

/* ---------- 2 Custom roles builder ---------- */
export function RolesTab({ setError, setNotice }) {
  const { data, reload } = useLoad('/api/admin/roles', setError);
  const [editing, setEditing] = useState(null); // role or 'new'
  const [form, setForm] = useState({ name: '', description: '', permissions: [], approvalRequired: [] });
  if (!data) return <div className="adm-skel" />;
  const open = (role) => {
    setEditing(role || 'new');
    setForm(role ? {
      name: role.name, description: role.description || '',
      permissions: role.permissions || [], approvalRequired: role.approvalRequired || [],
    } : { name: '', description: '', permissions: [], approvalRequired: [] });
  };
  const save = async () => {
    try {
      if (editing === 'new') await api('/api/admin/roles', { method: 'POST', body: form });
      else await api(`/api/admin/roles/${editing.id}`, { method: 'PATCH', body: form });
      setEditing(null); setNotice('Role saved — assigned employees updated instantly.'); reload();
    } catch (e) { setError(e); }
  };
  const act = async (fn, msg) => { try { await fn(); setNotice(msg); reload(); } catch (e) { setError(e); } };
  return (
    <>
      <div className="adm-toolbar">
        <p className="adm-muted adm-small grow">Custom roles with permission toggles. Assign a role in Employees → Edit → Role; per-employee overrides still apply on top.</p>
        <button type="button" className="adm-btn adm-btn--primary" onClick={() => open(null)}>New role</button>
      </div>
      <section className="adm-card">
        {data.roles.length === 0 && <p className="adm-muted">No custom roles yet. Built-in presets (Support, Moderator, Analyst, Manager) still work in Employees.</p>}
        <ul className="adm-mini">{data.roles.map((r) => (
          <li key={r.id}><span className="grow"><strong>{r.name}</strong>
            <small>{r.description || '—'} · {(r.permissions || []).length} features · {r.memberCount} employee(s)</small></span>
            <button type="button" className="adm-btn adm-btn--sm" onClick={() => open(r)}>Edit</button>
            <button type="button" className="adm-btn adm-btn--sm"
              onClick={() => act(() => api(`/api/admin/roles/${r.id}/clone`, { method: 'POST' }), 'Role cloned.')}>Clone</button>
            <button type="button" className="adm-btn adm-btn--sm adm-btn--danger"
              onClick={async () => { if (await confirmDialog(`Delete role ${r.name}? Employees keep their current toggles.`)) act(() => api(`/api/admin/roles/${r.id}`, { method: 'DELETE' }), 'Role deleted.'); }}>Delete</button>
          </li>
        ))}</ul>
      </section>
      {editing && (
        <div className="adm-drawer-wrap" role="dialog" aria-label="Role editor">
          <div className="adm-drawer">
            <div className="adm-drawer-head"><h3>{editing === 'new' ? 'New role' : `Edit ${editing.name}`}</h3>
              <button type="button" className="adm-btn adm-btn--sm" onClick={() => setEditing(null)}>Close</button></div>
            <label className="adm-field">Role name
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Content Lead" /></label>
            <label className="adm-field">Description
              <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
            <h4>Features this role can see</h4>
            <PermissionToggles defs={data.permissionDefs} value={form.permissions}
              onChange={(permissions) => setForm({ ...form, permissions })} />
            <h4>Major actions needing super-admin approval</h4>
            {(data.approvalActions || []).map((a) => (
              <Toggle key={a.key} label={a.label} checked={form.approvalRequired.includes(a.key)}
                onChange={(on) => setForm({
                  ...form,
                  approvalRequired: on ? [...form.approvalRequired, a.key]
                    : form.approvalRequired.filter((k) => k !== a.key),
                })} />
            ))}
            <button type="button" className="adm-btn adm-btn--primary" onClick={save}>Save role</button>
          </div>
        </div>
      )}
    </>
  );
}

/* Employee meta editor (role / overrides / approvals / IP / device / shift) */
export function EmployeeMetaEditor({ employee, setError, setNotice, onSaved }) {
  const [roles, setRoles] = useState([]);
  const [approvalActions, setApprovalActions] = useState([]);
  const meta = employee.staffMeta || {};
  const [form, setForm] = useState({
    roleId: meta.roleId || '',
    approvalRequired: meta.approvalRequired || [],
    allowedIps: (meta.allowedIps || []).join(', '),
    deviceRestriction: !!meta.deviceRestriction,
    shiftStart: meta.shiftStart || '', shiftEnd: meta.shiftEnd || '',
  });
  useEffect(() => {
    api('/api/admin/roles').then((d) => { setRoles(d.roles); setApprovalActions(d.approvalActions || []); }).catch(() => {});
  }, []);
  const save = async () => {
    try {
      const d = await api(`/api/admin/employees/${employee.id}/meta`, {
        method: 'PATCH',
        body: { ...form, roleId: form.roleId || null },
      });
      setNotice('Employee access settings saved.'); onSaved?.(d.employee);
    } catch (e) { setError(e); }
  };
  return (
    <div className="adm-meta-editor">
      <h4>Role, approvals &amp; security</h4>
      <label className="adm-field">Custom role
        <select value={form.roleId} onChange={(e) => setForm({ ...form, roleId: e.target.value })}>
          <option value="">No role — use toggles above</option>
          {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <small>Role features + the toggles above as per-employee overrides.</small>
      </label>
      <p className="adm-muted adm-small">Major actions needing your approval:</p>
      {approvalActions.map((a) => (
        <Toggle key={a.key} label={a.label} checked={form.approvalRequired.includes(a.key)}
          onChange={(on) => setForm({
            ...form,
            approvalRequired: on ? [...form.approvalRequired, a.key]
              : form.approvalRequired.filter((k) => k !== a.key),
          })} />
      ))}
      <label className="adm-field">Allowed IPs (comma separated, CIDR ok — empty = any)
        <input value={form.allowedIps} placeholder="203.0.113.10, 198.51.100.0/24"
          onChange={(e) => setForm({ ...form, allowedIps: e.target.value })} /></label>
      <Toggle label="Trusted-device restriction" hint="New devices need your approval in System → Security"
        checked={form.deviceRestriction}
        onChange={(on) => setForm({ ...form, deviceRestriction: on })} />
      <div className="adm-two">
        <label className="adm-field">Shift start<input type="time" value={form.shiftStart}
          onChange={(e) => setForm({ ...form, shiftStart: e.target.value })} /></label>
        <label className="adm-field">Shift end<input type="time" value={form.shiftEnd}
          onChange={(e) => setForm({ ...form, shiftEnd: e.target.value })} /></label>
      </div>
      <button type="button" className="adm-btn" onClick={save}>Save access settings</button>
    </div>
  );
}

/* ---------- 4 Tasks ---------- */
export function TasksTab({ setError, setNotice, can, me }) {
  const { data, reload } = useLoad('/api/admin/tasks', setError);
  const [form, setForm] = useState({ title: '', description: '', memberIds: [], priority: 'normal', deadline: '' });
  const [filter, setFilter] = useState('all');
  const [view, setView] = useState('board');
  const [q, setQ] = useState('');
  const [memberQ, setMemberQ] = useState('');
  const [edit, setEdit] = useState(null);
  if (!data) return <div className="adm-skel" />;
  const employees = data.employees || [];
  const memberPicker = (selected, onChange) => (
    <div className="task-members">
      <input placeholder="Search members to add…" value={memberQ} aria-label="Search members"
        onChange={(e) => setMemberQ(e.target.value)} />
      <div className="task-member-list">
        {employees.filter((u) => !memberQ
          || `${u.name || ''} ${u.email}`.toLowerCase().includes(memberQ.toLowerCase()))
          .map((u) => {
            const on = selected.includes(u.id);
            return (
              <button key={u.id} type="button" className={`task-member-chip${on ? ' on' : ''}`}
                aria-pressed={on}
                onClick={() => onChange(on ? selected.filter((x) => x !== u.id) : [...selected, u.id])}>
                <span className="task-avatar">{(u.name || u.email || '?')[0].toUpperCase()}</span>
                {u.name || u.email}{on ? ' ✓' : ''}
              </button>
            );
          })}
      </div>
      <small>{selected.length} member(s) on this task</small>
    </div>
  );
  const create = async () => {
    try {
      await api('/api/admin/tasks', { method: 'POST', body: { ...form, deadline: form.deadline || null } });
      setForm({ ...form, title: '', description: '', memberIds: [] });
      setNotice('Task created and members notified.'); reload();
    } catch (e) { setError(e); }
  };
  const patch = async (task, body) => {
    try { await api(`/api/admin/tasks/${task.id}`, { method: 'PATCH', body }); reload(); }
    catch (e) { setError(e); }
  };
  const tasks = data.tasks.filter((t) => (!q
    || `${t.title} ${t.description || ''}`.toLowerCase().includes(q.toLowerCase()))
    && (filter === 'all'
      || (filter === 'mine' && (t.memberIds || [t.assigneeId]).includes(me.user.id))
      || (filter === 'overdue' && t.overdue) || t.status === filter));
  const card = (t) => (
    <article key={t.id} className={`task-card${t.overdue ? ' is-overdue' : ''}`}>
      <header><strong>{t.title}</strong>
        <em className={`ad-badge ${t.priority === 'urgent' || t.priority === 'high' ? 'is-bad' : t.priority === 'low' ? 'is-draft' : 'is-wait'}`}>{t.priority}</em></header>
      {t.description && <p>{t.description}</p>}
      <div className="task-card-members">
        {(t.members || []).map((m) => (
          <span key={m.id} className="task-member-chip on" title={m.name}>
            <span className="task-avatar">{(m.name || '?')[0].toUpperCase()}</span>{m.name}
          </span>
        ))}
      </div>
      <small>{t.deadline ? `Due ${fmtDT(t.deadline)}` : 'No due date'}{t.overdue ? ' · ⚠️ OVERDUE' : ''}
        {' · by '}{t.assignerName}</small>
      {(t.comments || []).slice(-3).map((c) => (
        <small key={c.id} className="adm-comment">{c.name}: {c.text}</small>
      ))}
      <div className="task-card-actions">
        <select aria-label="Task status" value={t.status}
          onChange={(e) => patch(t, { status: e.target.value })}>
          <option value="todo">To do</option>
          <option value="in_progress">In progress</option>
          <option value="done">Done</option>
        </select>
        <button type="button" className="adm-btn adm-btn--sm" onClick={async () => {
          const comment = await promptDialog('Add a comment');
          if (comment) patch(t, { comment });
        }}>💬 Comment</button>
        {can('tasks.assign') && (
          <button type="button" className="adm-btn adm-btn--sm" onClick={() => setEdit({
            ...t, memberIds: t.memberIds || [t.assigneeId],
            deadline: t.deadline ? String(t.deadline).slice(0, 16) : '',
          })}>✏️ Edit / members</button>
        )}
        {can('tasks.assign') && (
          <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={async () => {
            if (!await confirmDialog(`Delete task "${t.title}"?`)) return;
            await api(`/api/admin/tasks/${t.id}`, { method: 'DELETE' }).catch(setError); reload();
          }}>Delete</button>
        )}
      </div>
    </article>
  );
  const cols = [['todo', '📋 To do'], ['in_progress', '🔄 In progress'], ['done', '✅ Done']];
  return (
    <>
      {can('tasks.assign') && (
        <section className="adm-card task-create"><h3>➕ New task</h3>
          <div className="adm-form-grid">
            <label className="adm-field">Title<input value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Review 10 channels" /></label>
            <label className="adm-field">Priority
              <select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
                {['low', 'normal', 'high', 'urgent'].map((p) => <option key={p}>{p}</option>)}
              </select></label>
            <label className="adm-field">Due date<input type="datetime-local" value={form.deadline}
              onChange={(e) => setForm({ ...form, deadline: e.target.value })} /></label>
          </div>
          <label className="adm-field">Description<textarea rows="2" value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
          <p className="adm-field"><span>Members (add one or many)</span>
            {memberPicker(form.memberIds, (ids) => setForm({ ...form, memberIds: ids }))}</p>
          <button type="button" className="adm-btn adm-btn--primary" onClick={create}>Create task</button>
        </section>
      )}
      <div className="adm-toolbar task-toolbar">
        <input className="drive-search" placeholder="Search tasks…" value={q}
          onChange={(e) => setQ(e.target.value)} aria-label="Search tasks" />
        {['all', 'mine', 'todo', 'in_progress', 'done', 'overdue'].map((f) => (
          <button key={f} type="button" className={`adm-chip ${filter === f ? 'on' : ''}`}
            onClick={() => setFilter(f)}>{f === 'mine' ? 'My tasks' : f.replace('_', ' ')}</button>
        ))}
        <span className="task-view-toggle">
          <button type="button" className={`adm-chip ${view === 'board' ? 'on' : ''}`} onClick={() => setView('board')}>▦ Board</button>
          <button type="button" className={`adm-chip ${view === 'list' ? 'on' : ''}`} onClick={() => setView('list')}>☰ List</button>
        </span>
      </div>
      {view === 'board' ? (
        <div className="task-board">
          {cols.map(([status, label]) => (
            <section key={status} className="task-column">
              <h4>{label} <span>({tasks.filter((t) => t.status === status).length})</span></h4>
              {tasks.filter((t) => t.status === status).map(card)}
              {!tasks.some((t) => t.status === status) && <p className="adm-muted">Nothing here.</p>}
            </section>
          ))}
        </div>
      ) : (
        <section className="adm-card"><div className="task-list">
          {tasks.map(card)}{!tasks.length && <p className="adm-muted">No tasks here.</p>}
        </div></section>
      )}
      {edit && (
        <div className="ads-edit-overlay" role="dialog" aria-modal="true" aria-label="Edit task">
          <div className="ads-edit-modal">
            <h3>✏️ Edit task</h3>
            <div className="ads-edit-grid">
              <label>Title<input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></label>
              <label>Priority<select value={edit.priority} onChange={(e) => setEdit({ ...edit, priority: e.target.value })}>
                {['low', 'normal', 'high', 'urgent'].map((p) => <option key={p}>{p}</option>)}</select></label>
              <label>Due date<input type="datetime-local" value={edit.deadline}
                onChange={(e) => setEdit({ ...edit, deadline: e.target.value })} /></label>
              <label>Status<select value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })}>
                <option value="todo">To do</option><option value="in_progress">In progress</option>
                <option value="done">Done</option></select></label>
            </div>
            <label className="adm-field">Description<textarea rows="3" value={edit.description || ''}
              onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></label>
            <p className="adm-field"><span>Members</span>
              {memberPicker(edit.memberIds, (ids) => setEdit({ ...edit, memberIds: ids }))}</p>
            <div className="ads-edit-actions">
              <button type="button" className="btn btn-glass" onClick={() => setEdit(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={async () => {
                await patch(edit, { title: edit.title, description: edit.description,
                  priority: edit.priority, deadline: edit.deadline || null,
                  status: edit.status, memberIds: edit.memberIds });
                setEdit(null); setNotice('Task updated — members notified.');
              }}>Save task</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/* ---------- 5 Attendance ---------- */
export function AttendanceTab({ setError, setNotice, can }) {
  const { data, reload } = useLoad('/api/admin/attendance?days=7', setError);
  const act = async (action) => {
    try {
      await api(`/api/admin/attendance/${action}`, { method: 'POST' });
      setNotice(`Attendance: ${action.replace('-', ' ')} recorded.`); reload();
    } catch (e) { setError(e); }
  };
  if (!data) return <div className="adm-skel" />;
  const mineToday = (data.mine || []).find((r) => !r.clockOutAt);
  const weekHours = (data.mine || []).reduce((s, r) => s + (r.workedSeconds || 0), 0);
  return (
    <>
      <section className="adm-card"><h3>My attendance</h3>
        <p className="adm-muted adm-small">
          {mineToday ? `Clocked in ${fmtDT(mineToday.clockInAt)} · ${fmtH(mineToday.workedSeconds)} today${mineToday.onBreak ? ' · on break' : ''}`
            : 'Not clocked in.'} · {fmtH(weekHours)} in the last 7 days.
        </p>
        <div className="adm-toolbar">
          <FaceClockButton setError={setError} setNotice={setNotice} onChange={reload} />
          {mineToday && !mineToday.onBreak && <button type="button" className="adm-btn" onClick={() => act('break-start')}>Start break</button>}
          {mineToday?.onBreak && <button type="button" className="adm-btn" onClick={() => act('break-end')}>End break</button>}
          {(can('attendance.manage') || can('data.export')) && (
            <button type="button" className="adm-btn"
              onClick={() => downloadCsv('/api/admin/attendance/export', 'telnexa-attendance.csv', setError)}>Export CSV</button>
          )}
        </div>
      </section>
      {(data.absent || []).length > 0 && (
        <p className="adm-banner adm-banner--error">Absent today: {data.absent.map((a) => a.userName).join(', ')}</p>
      )}
      <section className="adm-card"><h3>{data.canAll ? 'Team timesheet (7 days)' : 'My timesheet (7 days)'}</h3>
        <div className="adm-table-wrap"><table className="adm-table">
          <thead><tr><th>Employee</th><th>Clock in</th><th>Clock out</th><th>Worked</th><th>Flags</th></tr></thead>
          <tbody>{data.records.map((r) => (
            <tr key={r.id}><td>{r.userName}</td><td>{fmtDT(r.clockInAt)}</td>
              <td>{r.clockOutAt ? fmtDT(r.clockOutAt) : '—'}</td><td>{fmtH(r.workedSeconds)}</td>
              <td>{(r.flags || []).map((f) => <span key={f} className="adm-badge adm-badge--bad">{f}</span>)}</td></tr>
          ))}</tbody>
        </table></div>
      </section>
    </>
  );
}

/* Clock button for sidebar (all staff) — face scan version. */
export function ClockButton(props) {
  return <FaceClockButton {...props} />;
}

/* ---------- 6 Performance ---------- */
export function PerformanceTab({ setError }) {
  const [period, setPeriod] = useState('week');
  const { data } = useLoad(`/api/admin/performance?period=${period}`, setError, [period]);
  const maxDone = Math.max(1, ...(data?.rows || []).map((r) => r.tasksDone));
  return (
    <>
      <div className="adm-toolbar">
        {['week', 'month'].map((p) => (
          <button key={p} type="button" className={`adm-chip ${period === p ? 'on' : ''}`}
            onClick={() => setPeriod(p)}>{p === 'week' ? 'This week' : 'This month'}</button>
        ))}
        <span className="grow" />
        <button type="button" className="adm-btn"
          onClick={() => downloadCsv(`/api/admin/performance/export?period=${period}`, `telnexa-performance-${period}.csv`, setError)}>Export CSV</button>
      </div>
      {!data ? <div className="adm-skel" /> : (
        <section className="adm-card">
          <div className="adm-table-wrap"><table className="adm-table">
            <thead><tr><th>Employee</th><th>Tasks done</th><th>On time</th><th>Overdue</th>
              <th>Actions</th><th>Hours</th><th>Approvals</th></tr></thead>
            <tbody>{data.rows.map((r) => (
              <tr key={r.userId}><td><strong>{r.name}</strong><small className="adm-muted"> {r.email}</small>
                <span className="adm-perf-bar"><i style={{ width: `${(r.tasksDone / maxDone) * 100}%` }} /></span></td>
                <td>{r.tasksDone}/{r.tasksAssigned}</td>
                <td>{r.onTimeRate == null ? '—' : `${r.onTimeRate}%`}</td>
                <td>{r.tasksOverdue}</td><td>{r.actions}</td>
                <td>{r.attendanceHours}h</td><td>{r.approvalsHandled}</td></tr>
            ))}</tbody>
          </table></div>
        </section>
      )}
    </>
  );
}

/* ---------- 7 Internal chat ---------- */
export function ChatTab({ setError, me }) {
  const { data, reload } = useLoad('/api/admin/chat/channels', setError);
  const [active, setActive] = useState(null); // {type:'channel'|'dm', id, label}
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [typing, setTyping] = useState('');
  const [newChannel, setNewChannel] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [search, setSearch] = useState('');
  const [recording, setRecording] = useState(false);
  const recorderRef = useRef(null);
  const bottomRef = useRef(null);
  const loadMessages = useCallback(async (target) => {
    if (!target) return;
    const q = target.type === 'channel' ? `channelId=${target.id}` : `dmUserId=${target.id}`;
    const d = await api(`/api/admin/chat/messages?${q}`);
    setMessages(d.messages);
    api('/api/admin/chat/read', {
      method: 'POST',
      body: target.type === 'channel' ? { channelId: target.id } : { dmUserId: target.id },
    }).catch(() => {});
  }, []);
  useEffect(() => {
    if (!active && data?.channels?.length) {
      const general = data.channels.find((c) => c.slug === 'general') || data.channels[0];
      setActive({ type: 'channel', id: general.id, label: `#${general.name}` });
    }
  }, [data, active]);
  useEffect(() => { loadMessages(active).catch(setError); }, [active, loadMessages, setError]);
  useEffect(() => {
    const socket = getSocket();
    if (active?.type === 'channel') socket.emit('staffchat:join', active.id);
    const onMsg = ({ message }) => {
      const relevant = active && ((active.type === 'channel' && message.channelId === active.id)
        || (active.type === 'dm' && ((message.senderId === active.id && message.dmUserId === me.user.id)
          || (message.senderId === me.user.id && message.dmUserId === active.id))));
      if (relevant) setMessages((m) => [...m.filter((x) => x.id !== message.id), message]);
      reload();
    };
    const onTyping = () => { setTyping('Someone is typing…'); setTimeout(() => setTyping(''), 2500); };
    socket.on('staff:message', onMsg);
    socket.on('staff:typing', onTyping);
    return () => { socket.off('staff:message', onMsg); socket.off('staff:typing', onTyping); };
  }, [active, me.user.id, reload]);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages]);
  if (!data) return <div className="adm-skel" />;
  const send = async () => {
    if ((!text.trim() && !attachments.length) || !active) return;
    try {
      const d = await api('/api/admin/chat/messages', {
        method: 'POST',
        body: active.type === 'channel'
          ? { channelId: active.id, text, attachments, replyToId: replyTo?.id }
          : { dmUserId: active.id, text, attachments, replyToId: replyTo?.id },
      });
      setReplyTo(null);
      setMessages((m) => [...m.filter((x) => x.id !== d.message.id), d.message]);
      setText(''); setAttachments([]);
    } catch (e) { setError(e); }
  };
  const pinned = messages.filter((m) => m.pinned);
  return (
    <div className="adm-chat">
      <aside className="adm-chat-side">
        <h4>Channels</h4>
        {data.channels.map((c) => (
          <button key={c.id} type="button"
            className={active?.id === c.id ? 'on' : ''}
            onClick={() => setActive({ type: 'channel', id: c.id, label: `#${c.name}` })}>
            #{c.name}{c.unread > 0 && <span className="adm-unread">{c.unread}</span>}
          </button>
        ))}
        <div className="adm-chat-new">
          <input value={newChannel} placeholder="New channel" aria-label="New channel name"
            onChange={(e) => setNewChannel(e.target.value)} />
          <button type="button" className="adm-btn adm-btn--sm" onClick={async () => {
            try {
              await api('/api/admin/chat/channels', { method: 'POST', body: { name: newChannel } });
              setNewChannel(''); reload();
            } catch (e) { setError(e); }
          }}>Add</button>
        </div>
        <h4>Direct messages</h4>
        {data.staff.map((u) => (
          <button key={u.id} type="button" className={active?.id === u.id ? 'on' : ''}
            onClick={() => setActive({ type: 'dm', id: u.id, label: u.name || u.email })}>
            <span className={`adm-dot ${u.online ? 'on' : ''}`} />{u.name || u.email}
            {u.unread > 0 && <span className="adm-unread">{u.unread}</span>}
          </button>
        ))}
      </aside>
      <section className="adm-chat-main">
        <h3>{active?.label || 'Staff chat'}</h3>
        {pinned.length > 0 && (
          <div className="adm-pinned">📌 {pinned[pinned.length - 1].senderName}: {pinned[pinned.length - 1].text}</div>
        )}
        <div className="chat-search">
          <input placeholder="🔎 Search in this chat…" value={search} aria-label="Search in chat"
            onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="adm-chat-msgs chat-premium">
          {messages.filter((m) => !search || String(m.text || '').toLowerCase().includes(search.toLowerCase()))
            .map((m, idx, arr) => {
            const day = new Date(m.createdAt).toDateString();
            const showDay = idx === 0 || new Date(arr[idx - 1].createdAt).toDateString() !== day;
            const mine = m.senderId === me.user.id;
            return (
            <div key={m.id}>
              {showDay && <div className="chat-date-sep">{day}</div>}
              <div className={`adm-msg chat-bubble ${mine ? 'mine' : ''}`}>
                <span className="task-avatar chat-avatar">{(m.senderName || '?')[0].toUpperCase()}</span>
                <div className="chat-bubble-body">
                  <strong>{m.senderName}</strong>
                  {m.replyTo && <blockquote className="chat-quote">↩ {m.replyTo.senderName}: {m.replyTo.text}</blockquote>}
                  {m.text && <span>{m.text}</span>}
                  <AttachmentList attachments={m.attachments} />
                  {Object.entries(m.reactions || {}).filter(([, v]) => v.length).length > 0 && (
                    <span className="chat-reactions">
                      {Object.entries(m.reactions).filter(([, v]) => v.length)
                        .map(([e, v]) => <em key={e}>{e} {v.length}</em>)}
                    </span>
                  )}
                  <small>{fmtDT(m.createdAt)}{m.editedAt ? ' · edited' : ''}{m.pinned ? ' · 📌 pinned' : ''}
                    {mine ? ' · ✓✓' : ''}</small>
                  <span className="chat-actions">
                    <button type="button" onClick={() => setReplyTo(m)}>↩ Reply</button>
                    {['❤️', '👍', '😂', '🎉'].map((e) => (
                      <button key={e} type="button" aria-label={`React ${e}`} onClick={async () => {
                        await api(`/api/admin/chat/messages/${m.id}/react`, { method: 'POST', body: { emoji: e } }).catch(setError);
                        loadMessages(active);
                      }}>{e}</button>
                    ))}
                    <button type="button" onClick={async () => {
                      await api(`/api/admin/chat/messages/${m.id}/pin`, { method: 'POST' }).catch(setError);
                      loadMessages(active);
                    }}>{m.pinned ? 'Unpin' : '📌 Pin'}</button>
                    {mine && <button type="button" onClick={async () => {
                      const t = await promptDialog('Edit message', m.text || '');
                      if (t != null) { await api(`/api/admin/chat/messages/${m.id}`, { method: 'PATCH', body: { text: t } }).catch(setError); loadMessages(active); }
                    }}>✏️ Edit</button>}
                    {mine && <button type="button" onClick={async () => {
                      if (!await confirmDialog('Delete this message?')) return;
                      await api(`/api/admin/chat/messages/${m.id}`, { method: 'DELETE' }).catch(setError);
                      loadMessages(active);
                    }}>🗑 Delete</button>}
                  </span>
                </div>
              </div>
            </div>
            );
          })}
          <div ref={bottomRef} />
        </div>
        {replyTo && <p className="chat-replying">↩ Replying to {replyTo.senderName}: “{String(replyTo.text || '').slice(0, 80)}”
          <button type="button" className="adm-link-btn" onClick={() => setReplyTo(null)}>Cancel</button></p>}
        {typing && <p className="adm-muted adm-small">{typing}</p>}
        <AttachmentField label="Attach image / video" value={attachments} onChange={setAttachments} />
        <div className="adm-chat-compose">
          <input value={text} placeholder="Message staff…" aria-label="Message"
            onChange={(e) => {
              setText(e.target.value);
              getSocket().emit('staff:typing', active?.type === 'channel'
                ? { channelId: active.id } : { dmUserId: active?.id });
            }}
            onKeyDown={(e) => { if (e.key === 'Enter') send(); }} />
          <button type="button" className="adm-btn" aria-label="Voice note" onClick={async () => {
            if (recording) { recorderRef.current?.stop(); return; }
            if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
              setError(new Error('Voice notes need microphone support in this browser — type a message instead.')); return;
            }
            try {
              const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
              const rec = new MediaRecorder(stream); const chunks = [];
              rec.ondataavailable = (e) => chunks.push(e.data);
              rec.onstop = async () => {
                setRecording(false); stream.getTracks().forEach((t) => t.stop());
                const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
                const reader = new FileReader();
                reader.onload = async () => {
                  await api('/api/admin/chat/messages', { method: 'POST', body: {
                    ...(active.type === 'channel' ? { channelId: active.id } : { dmUserId: active.id }),
                    text: '🎤 Voice note', voiceNote: true,
                    attachments: [{ url: reader.result, name: 'voice-note.webm', kind: 'video' }],
                  } }).catch(setError);
                  loadMessages(active);
                };
                reader.readAsDataURL(blob);
              };
              recorderRef.current = rec; rec.start(); setRecording(true);
            } catch { setError(new Error('Microphone blocked — allow mic access or type a message.')); }
          }}>{recording ? '⏹ Stop' : '🎤'}</button>
          <button type="button" className="adm-btn adm-btn--primary" onClick={send}>Send</button>
        </div>
      </section>
    </div>
  );
}

/* ---------- 8 Approvals + problems ---------- */
export function ApprovalsTab({ setError, setNotice, can }) {
  const { data, reload } = useLoad('/api/admin/approvals', setError);
  const [problem, setProblem] = useState({ title: '', body: '', priority: 'normal' });
  const [proof, setProof] = useState([]);
  if (!data) return <div className="adm-skel" />;
  const decide = async (a, approve) => {
    const note = await promptDialog(approve ? 'Approval note (optional)' : 'Reason for rejecting') || '';
    try {
      await api(`/api/admin/approvals/${a.id}/decide`, { method: 'POST', body: { approve, note } });
      setNotice(approve ? 'Approved and done.' : 'Rejected.'); reload();
    } catch (e) { setError(e); }
  };
  const pending = data.approvals.filter((a) => a.status === 'pending');
  const decided = data.approvals.filter((a) => a.status !== 'pending');
  const row = (a) => (
    <li key={a.id}>
      <span className="grow">
        <strong>{a.kind === 'problem' ? `Problem: ${a.title}` : a.summary}</strong>
        <small>{a.requesterEmail} · {fmtDT(a.createdAt)}
          {a.priority ? ` · ${a.priority}` : ''}{a.reason ? ` · “${a.reason}”` : ''}
          {a.body ? ` · ${a.body}` : ''}
          {a.result ? ` · ${a.result}` : ''}
          {a.decisionNote ? ` · note: ${a.decisionNote}` : ''}</small>
        <AttachmentList attachments={a.attachments} />
      </span>
      <span className={`adm-badge ${a.status === 'approved' ? 'adm-badge--ok' : a.status === 'rejected' ? 'adm-badge--bad' : 'adm-badge--accent'}`}>
        {a.status}
      </span>
      {a.status === 'pending' && can('approvals.decide') && (
        <>
          <button type="button" className="adm-btn adm-btn--sm adm-btn--primary" onClick={() => decide(a, true)}>Approve</button>
          <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={() => decide(a, false)}>Reject</button>
        </>
      )}
    </li>
  );
  return (
    <>
      <section className="adm-card"><h3>Waiting for approval ({pending.length})</h3>
        {pending.length === 0 ? <p className="adm-muted">Nothing waiting. Major employee actions (deletes, bulk delete, flags, announcements to everyone, exports) land here first.</p>
          : <ul className="adm-mini">{pending.map(row)}</ul>}
      </section>
      <section className="adm-card"><h3>Report a problem</h3>
        <div className="adm-form-grid">
          <label className="adm-field">Title<input value={problem.title}
            onChange={(e) => setProblem({ ...problem, title: e.target.value })}
            placeholder="e.g. Store page showing wrong channels" /></label>
          <label className="adm-field">Priority
            <select value={problem.priority} onChange={(e) => setProblem({ ...problem, priority: e.target.value })}>
              {['low', 'normal', 'high', 'urgent'].map((p) => <option key={p}>{p}</option>)}
            </select></label>
        </div>
        <label className="adm-field">Details<textarea rows="2" value={problem.body}
          onChange={(e) => setProblem({ ...problem, body: e.target.value })} /></label>
        <AttachmentField label="Proof (image / video — upload or link)" value={proof} onChange={setProof} />
        <button type="button" className="adm-btn adm-btn--primary" onClick={async () => {
          try {
            await api('/api/admin/problems', { method: 'POST', body: { ...problem, attachments: proof } });
            setProblem({ title: '', body: '', priority: 'normal' }); setProof([]);
            setNotice('Problem sent to the super admin.'); reload();
          } catch (e) { setError(e); }
        }}>Send to super admin</button>
      </section>
      {decided.length > 0 && (
        <section className="adm-card"><h3>History</h3><ul className="adm-mini">{decided.slice(0, 20).map(row)}</ul></section>
      )}
    </>
  );
}

/* ---------- 10 Security ---------- */
export function SecurityTab({ setError, setNotice }) {
  const { data, reload } = useLoad('/api/admin/security/devices', setError);
  if (!data) return <div className="adm-skel" />;
  const decide = async (d, status) => {
    try {
      await api(`/api/admin/security/devices/${d.id}`, { method: 'PATCH', body: { status } });
      setNotice(`Device ${status}.`); reload();
    } catch (e) { setError(e); }
  };
  return (
    <>
      <SecurityOverviewCard setError={setError} />
      <p className="adm-muted adm-small">Per-employee allowed IPs and trusted-device restriction are set in Employees → Edit → Role, approvals &amp; security. New devices appear here for approval. Super admins are exempt.</p>
      <section className="adm-card"><h3>Employee devices</h3>
        {data.devices.length === 0 && <p className="adm-muted">No device requests yet.</p>}
        <ul className="adm-mini">{data.devices.map((d) => (
          <li key={d.id}><span className="grow"><strong>{d.userName || d.userEmail}</strong>
            <small>{d.label} · {d.ip || 'IP unknown'} · {fmtDT(d.createdAt)}</small></span>
            <span className={`adm-badge ${d.status === 'approved' ? 'adm-badge--ok' : d.status === 'rejected' ? 'adm-badge--bad' : 'adm-badge--accent'}`}>{d.status}</span>
            {d.status !== 'approved' && <button type="button" className="adm-btn adm-btn--sm adm-btn--primary" onClick={() => decide(d, 'approved')}>Approve</button>}
            {d.status !== 'rejected' && <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={() => decide(d, 'rejected')}>Reject</button>}
          </li>
        ))}</ul>
      </section>
      <section className="adm-card"><h3>Restrictions summary</h3>
        <ul className="adm-mini">{data.employees.map((u) => (
          <li key={u.id}><Avatar user={u} /><span className="grow"><strong>{u.name || u.email}</strong>
            <small>IPs: {(u.staffMeta?.allowedIps || []).join(', ') || 'any'} ·
              Device restriction: {u.staffMeta?.deviceRestriction ? 'on' : 'off'}</small></span></li>
        ))}</ul>
      </section>
    </>
  );
}

/* ---------- 16 Bulk bar (used in Users / Channels) ---------- */
export function BulkBar({ kind, selected, clear, actions, setError, setNotice, reload }) {
  if (!selected.length) return null;
  const run = async (action, label) => {
    if (action === 'delete' && !await confirmDialog(`Bulk delete ${selected.length} ${kind}?`)) return;
    try {
      const d = await api('/api/admin/bulk', { method: 'POST', body: { kind, action, ids: selected } });
      setNotice(d.approvalRequired ? d.message : `${label}: ${d.done} done, ${d.failed} failed.`);
      clear(); reload?.();
    } catch (e) {
      if (e.data?.approvalRequired) { setNotice(e.data.message); clear(); }
      else setError(e);
    }
  };
  return (
    <div className="adm-bulkbar" role="toolbar" aria-label="Bulk actions">
      <strong>{selected.length} selected</strong>
      {actions.map(([action, label]) => (
        <button key={action} type="button"
          className={`adm-btn adm-btn--sm ${action === 'delete' ? 'adm-btn--danger' : ''}`}
          onClick={() => run(action, label)}>{label}</button>
      ))}
      <button type="button" className="adm-btn adm-btn--sm" onClick={clear}>Clear</button>
    </div>
  );
}

/* ---------- 17 Scheduled announcements ---------- */
export function ScheduledTab({ setError, setNotice }) {
  const { data, reload } = useLoad('/api/admin/scheduled-announcements', setError);
  const [form, setForm] = useState({
    title: '', body: '', url: '/', target: 'all', scheduledAt: '', recurrence: 'none',
  });
  if (!data) return <div className="adm-skel" />;
  const create = async () => {
    try {
      await api('/api/admin/scheduled-announcements', {
        method: 'POST',
        body: { ...form, scheduledAt: form.scheduledAt ? new Date(form.scheduledAt).toISOString() : null },
      });
      setForm({ ...form, title: '', body: '' }); setNotice('Announcement scheduled.'); reload();
    } catch (e) { setError(e); }
  };
  const act = async (fn, msg) => { try { await fn(); setNotice(msg); reload(); } catch (e) { setError(e); } };
  return (
    <>
      <section className="adm-card"><h3>Schedule an announcement</h3>
        <div className="adm-form-grid">
          <label className="adm-field">Title<input value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
          <label className="adm-field">Send at<input type="datetime-local" value={form.scheduledAt}
            onChange={(e) => setForm({ ...form, scheduledAt: e.target.value })} /></label>
          <label className="adm-field">Audience
            <select value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })}>
              <option value="all">Everyone</option><option value="new">New users (7 days)</option>
              <option value="verified">Verified users</option><option value="premium">Premium</option>
            </select></label>
          <label className="adm-field">Repeat
            <select value={form.recurrence} onChange={(e) => setForm({ ...form, recurrence: e.target.value })}>
              <option value="none">Once</option><option value="daily">Daily</option><option value="weekly">Weekly</option>
            </select></label>
        </div>
        <label className="adm-field">Message<textarea rows="2" value={form.body}
          onChange={(e) => setForm({ ...form, body: e.target.value })} /></label>
        <button type="button" className="adm-btn adm-btn--primary" onClick={create}>Schedule</button>
      </section>
      <section className="adm-card"><h3>Scheduled &amp; history</h3>
        {data.scheduled.length === 0 && <p className="adm-muted">Nothing scheduled.</p>}
        <ul className="adm-mini">{data.scheduled.map((a) => (
          <li key={a.id}><span className="grow"><strong>{a.title}</strong>
            <small>{a.target} · {fmtDT(a.scheduledAt)} · {a.recurrence}
              {a.recipients != null ? ` · sent to ${a.recipients}` : ''}</small></span>
            <span className="adm-badge">{a.status}</span>
            {a.status === 'scheduled' && (
              <>
                <button type="button" className="adm-btn adm-btn--sm"
                  onClick={() => act(() => api(`/api/admin/scheduled-announcements/${a.id}/send-now`, { method: 'POST' }), 'Announcement sent.')}>Send now</button>
                <button type="button" className="adm-btn adm-btn--sm adm-btn--danger"
                  onClick={() => act(() => api(`/api/admin/scheduled-announcements/${a.id}`, { method: 'DELETE' }), 'Cancelled.')}>Cancel</button>
              </>
            )}
          </li>
        ))}</ul>
      </section>
    </>
  );
}

/* ---------- 18 Banners ---------- */
export function BannersTab({ setError, setNotice }) {
  const { data, reload } = useLoad('/api/admin/banners', setError);
  const empty = {
    title: '', text: '', media: [], linkUrl: '', ctaLabel: '', bg: '#0e7490', fg: '#ffffff',
    kind: 'banner', audience: 'all', startsAt: '', endsAt: '', enabled: true,
  };
  const [form, setForm] = useState(empty);
  const [editingId, setEditingId] = useState(null);
  if (!data) return <div className="adm-skel" />;
  const save = async () => {
    try {
      const body = {
        ...form, media: undefined, mediaUrl: form.media[0]?.url || '',
        startsAt: form.startsAt ? new Date(form.startsAt).toISOString() : null,
        endsAt: form.endsAt ? new Date(form.endsAt).toISOString() : null,
      };
      if (editingId) await api(`/api/admin/banners/${editingId}`, { method: 'PATCH', body });
      else await api('/api/admin/banners', { method: 'POST', body });
      setForm(empty); setEditingId(null); setNotice('Banner saved — live in the app.'); reload();
    } catch (e) { setError(e); }
  };
  return (
    <>
      <section className="adm-card"><h3>{editingId ? 'Edit banner' : 'New banner / notice'}</h3>
        <div className="adm-banner-preview" style={{ background: form.bg, color: form.fg }}>
          {form.media[0] && (form.media[0].url.startsWith('data:video') || /\.(mp4|webm)$/i.test(form.media[0].url)
            ? <video src={form.media[0].url} autoPlay muted loop playsInline />
            : <img src={form.media[0].url} alt="" />)}
          <strong>{form.title || 'Banner title'}</strong><span>{form.text || 'Banner text preview'}</span>
        </div>
        <div className="adm-form-grid">
          <label className="adm-field">Title<input value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
          <label className="adm-field">Type
            <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
              <option value="banner">Homepage banner</option>
              <option value="notice">Maintenance notice bar</option>
            </select></label>
          <label className="adm-field">Link URL<input value={form.linkUrl} placeholder="/guide"
            onChange={(e) => setForm({ ...form, linkUrl: e.target.value })} /></label>
          <label className="adm-field">Audience
            <select value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}>
              <option value="all">Everyone</option>
              <option value="free">Free users</option>
              <option value="premium">Premium users</option>
              <option value="verified">Verified</option>
              <option value="new">New users</option>
            </select></label>
          <label className="adm-field">CTA button text<input value={form.ctaLabel}
            onChange={(e) => setForm({ ...form, ctaLabel: e.target.value })} /></label>
          <label className="adm-field">Background<input type="color" value={form.bg}
            onChange={(e) => setForm({ ...form, bg: e.target.value })} /></label>
          <label className="adm-field">Text colour<input type="color" value={form.fg}
            onChange={(e) => setForm({ ...form, fg: e.target.value })} /></label>
          <label className="adm-field">Starts<input type="datetime-local" value={form.startsAt}
            onChange={(e) => setForm({ ...form, startsAt: e.target.value })} /></label>
          <label className="adm-field">Ends<input type="datetime-local" value={form.endsAt}
            onChange={(e) => setForm({ ...form, endsAt: e.target.value })} /></label>
        </div>
        <AttachmentField single label="Banner media (image / GIF / video — upload from device or link)"
          value={form.media} onChange={(list) => setForm({ ...form, media: list })} />
        <label className="adm-field">Text<textarea rows="2" value={form.text}
          onChange={(e) => setForm({ ...form, text: e.target.value })} /></label>
        <Toggle label="Enabled" checked={form.enabled}
          onChange={(on) => setForm({ ...form, enabled: on })} />
        <button type="button" className="adm-btn adm-btn--primary" onClick={save}>
          {editingId ? 'Save banner' : 'Create banner'}
        </button>
        {editingId && <button type="button" className="adm-btn" onClick={() => { setEditingId(null); setForm(empty); }}>Cancel edit</button>}
      </section>
      <section className="adm-card"><h3>Banners</h3>
        {data.banners.filter((b) => !['offer', 'ad', 'announcement'].includes(b.kind)).length === 0 && <p className="adm-muted">No banners yet. Homepage offers live in the Homepage offers tab.</p>}
        <ul className="adm-mini">{data.banners.filter((b) => !['offer', 'ad', 'announcement'].includes(b.kind)).map((b) => (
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
                media: (b.mediaUrl || b.imageUrl) ? [{ url: b.mediaUrl || b.imageUrl, kind: b.mediaType }] : [],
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

/* ---------- 20 Advanced analytics ---------- */
export function AdvancedAnalyticsTab({ setError }) {
  const [days, setDays] = useState(30);
  const { data } = useLoad(`/api/admin/analytics/advanced?days=${days}`, setError, [days]);
  if (!data) return <div className="adm-skel" />;
  const maxGrowth = Math.max(1, ...data.growth.map((g) => g.signups + g.plays));
  const splitList = (title, rows) => (
    <section className="adm-card"><h3>{title}</h3>
      {rows.length === 0 ? <p className="adm-muted adm-small">No data yet.</p> : (
        <ul className="adm-mini">{rows.map((r) => (
          <li key={r.label}><span className="grow">{r.label}</span><strong>{fmtNum(r.count)}</strong></li>
        ))}</ul>
      )}</section>
  );
  return (
    <>
      <div className="adm-toolbar">
        {[7, 30, 90].map((d) => (
          <button key={d} type="button" className={`adm-chip ${days === d ? 'on' : ''}`}
            onClick={() => setDays(d)}>{d} days</button>
        ))}
        <span className="grow" />
        <button type="button" className="adm-btn"
          onClick={() => downloadCsv(`/api/admin/analytics/advanced/export?days=${days}`, 'telnexa-advanced-analytics.csv', setError)}>Export CSV</button>
      </div>
      <div className="adm-stats">
        {data.retention.map((r) => (
          <div key={r.days} className="adm-stat">
            <strong>{r.rate == null ? '—' : `${r.rate}%`}</strong>
            <span>{r.days}-day retention ({r.retained}/{r.cohort})</span>
          </div>
        ))}
      </div>
      <section className="adm-card"><h3>Growth — signups + plays per day</h3>
        <div className="adm-bars">{data.growth.map((g) => (
          <div key={g.day} className="adm-bar-col" title={`${g.day}: ${g.signups} signups, ${g.plays} plays`}>
            <span className="adm-bar-track"><i style={{ height: `${Math.max(g.signups + g.plays ? 5 : 0, ((g.signups + g.plays) / maxGrowth) * 100)}%` }} /></span>
            <span className="adm-bar-label">{g.day.slice(5)}</span>
          </div>
        ))}</div>
      </section>
      <section className="adm-card"><h3>Funnel</h3>
        {data.funnel.map((f) => (
          <div key={f.step} className="adm-funnel-row">
            <span>{f.step}</span>
            <span className="adm-funnel-bar"><i style={{ width: `${f.conversion}%` }} /></span>
            <strong>{fmtNum(f.count)} · {f.conversion}%</strong>
          </div>
        ))}
      </section>
      <div className="adm-two">
        <section className="adm-card"><h3>Top searches</h3>
          {data.topSearches.length === 0 ? <p className="adm-muted adm-small">No searches logged yet.</p> : (
            <ul className="adm-mini">{data.topSearches.map((s, i) => (
              <li key={s.query}><span className="adm-num">{i + 1}</span>
                <span className="grow">{s.query}</span><strong>{s.count}</strong></li>
            ))}</ul>
          )}</section>
        {splitList('Devices (last login)', data.deviceSplit)}
        {splitList('Countries (from login headers)', data.countrySplit)}
      </div>
    </>
  );
}

/* ---------- 23 Alerts ---------- */
export function AlertsTab({ setError, setNotice, me }) {
  const { data, reload } = useLoad('/api/admin/alerts', setError);
  if (!data) return <div className="adm-skel" />;
  return (
    <>
      {me.isSuperAdmin && (
        <div className="adm-toolbar">
          <button type="button" className="adm-btn" onClick={async () => {
            try {
              const d = await api('/api/admin/alerts/evaluate', { method: 'POST' });
              setNotice(d.created.length ? `${d.created.length} new alert(s).` : 'No new alerts.');
              reload();
            } catch (e) { setError(e); }
          }}>Check now</button>
        </div>
      )}
      <section className="adm-card">
        {data.alerts.length === 0 && <p className="adm-muted">No alerts. Signup spikes, old approvals, overdue tasks and email/push problems appear here and notify the super admin.</p>}
        <ul className="adm-mini">{data.alerts.map((a) => (
          <li key={a.id}>
            <span className={`adm-badge ${a.severity === 'critical' ? 'adm-badge--bad' : a.severity === 'warning' ? 'adm-badge--accent' : ''}`}>{a.severity}</span>
            <span className="grow"><strong>{a.title}</strong>
              <small>{a.body} · {fmtDT(a.createdAt)}{a.acknowledgedAt ? ' · acknowledged' : ''}</small></span>
            {!a.acknowledgedAt && (
              <button type="button" className="adm-btn adm-btn--sm" onClick={async () => {
                await api(`/api/admin/alerts/${a.id}/ack`, { method: 'POST' }).catch(setError); reload();
              }}>Acknowledge</button>
            )}
          </li>
        ))}</ul>
      </section>
    </>
  );
}

/* ---------- 24 Feature flags ---------- */
export function FlagsTab({ setError, setNotice, can }) {
  const { data, reload, setData } = useLoad('/api/admin/flags', setError);
  if (!data) return <div className="adm-skel" />;
  const toggle = async (key, on) => {
    if (key === 'maintenance' && on
      && !await confirmDialog('Turn maintenance mode ON? Normal users will see a maintenance page. Staff can still use everything.')) return;
    try {
      const d = await api('/api/admin/flags', {
        method: 'PATCH', body: { flags: { ...data.flags, [key]: on } },
      });
      if (d.approvalRequired) setNotice(d.message);
      else { setData(d); setNotice('Feature flags updated.'); }
    } catch (e) {
      if (e.data?.approvalRequired) setNotice(e.data.message);
      else setError(e);
      reload();
    }
  };
  return (
    <section className="adm-card">
      <p className="adm-muted adm-small">Changes apply instantly and are audited. Employee changes may need super-admin approval (Approvals tab).</p>
      {data.defs.map((f) => (
        <Toggle key={f.key} label={f.label} hint={f.hint}
          checked={!!data.flags[f.key]} onChange={(on) => can('flags.manage') && toggle(f.key, on)} />
      ))}
      {data.flags.maintenance && (
        <p className="adm-banner adm-banner--error">Maintenance mode is ON — normal users see the maintenance page.</p>
      )}
    </section>
  );
}


/* ---------- v11.4.1 R2 free-tier guard (usage bars + settings) --- */
const fmtBytes = (b) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB`
  : b >= 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(1)} MB` : `${Math.round((b || 0) / 1024)} KB`);
function R2UsageSection({ usage, busy, act, setMsg, showActions }) {
  const [thresholds, setThresholds] = useState('');
  const [guardAt, setGuardAt] = useState('');
  const [hardGuard, setHardGuard] = useState(true);
  useEffect(() => {
    if (usage?.settings) {
      setThresholds(usage.settings.thresholds.join(', '));
      setGuardAt(String(usage.settings.guardAtPct));
      setHardGuard(!!usage.settings.hardGuard);
    }
  }, [usage?.settings?.thresholds?.join(','), usage?.settings?.guardAtPct, usage?.settings?.hardGuard]);
  if (!usage) return null;
  const bar = (m, usedText, limitText, detail) => (
    <div className="adm-r2-bar-row" key={m.key}>
      <div className="adm-r2-bar-head">
        <strong>{m.label}</strong>
        <span>{usedText} / {limitText} · {m.pct}%</span>
      </div>
      <div className="adm-r2-bar" role="progressbar" aria-valuenow={Math.min(100, m.pct)}
        aria-valuemin="0" aria-valuemax="100" aria-label={`${m.label} ${m.pct}% of free tier`}>
        <i className={m.pct >= 95 ? 'bad' : m.pct >= 70 ? 'warn' : ''}
          style={{ width: `${Math.max(1, Math.min(100, m.pct))}%` }} />
      </div>
      <small>{detail}
        {m.projectedDate ? ` · projected to reach the free limit around ${m.projectedDate}` : ' · no growth rate yet, so no projection'}
        {m.key !== 'storage' && m.projectedMonthEnd != null
          ? ` · projected month-end ${fmtNum(m.projectedMonthEnd)}` : ''}
      </small>
    </div>
  );
  const cf = usage.cloudflare || {};
  return (
    <div className="adm-r2-usage">
      <h4>R2 free-tier guard — {usage.sourceLabel}</h4>
      <p className="adm-muted adm-small" style={{ margin: '0 0 6px' }}>
        Free tier: 10 GB storage · 1M Class A (writes)/month · 10M Class B (reads)/month.
        Alerts at {(usage.settings?.thresholds || [70, 85, 95]).join('/')}%.
        Ops reset monthly (UTC, now {usage.month}); storage is cumulative.
        {usage.lastCheckAt ? ` Last check ${fmtDT(usage.lastCheckAt)}.` : ''}
      </p>
      {usage.fallbackActive && (
        <p className="adm-banner adm-banner--error" role="alert">
          R2 storage guard is ACTIVE{usage.fallbackSince ? ` since ${fmtDT(usage.fallbackSince)}` : ''}:
          new image uploads are falling back to database storage so R2 stays inside the free tier.
          The site keeps working. Free up R2 space, upgrade Cloudflare, or turn the guard off below.
        </p>
      )}
      {bar(usage.storage, fmtBytes(usage.storage.used), fmtBytes(usage.storage.limit),
        `${fmtNum(usage.storage.objectCount)} image(s) Telnexa uploaded to R2 since v11.4.1`)}
      {bar(usage.classA, fmtNum(usage.classA.used), fmtNum(usage.classA.limit),
        'Uploads / migration / test probes Telnexa made this month')}
      {bar(usage.classB, fmtNum(usage.classB.used), fmtNum(usage.classB.limit),
        `Server reads ${fmtNum(usage.classB.server)} + browser image-load estimate ${fmtNum(usage.classB.browserEstimate)}`)}
      <p className="adm-muted adm-small">{usage.note}</p>
      {cf.configured && !cf.error && (
        <p className="adm-muted adm-small">
          Cloudflare API ({fmtDT(cf.at)}): storage {fmtBytes(cf.storageBytes || 0)}
          {cf.storagePct != null ? ` (${cf.storagePct}%)` : ''} · {fmtNum(cf.objectCount || 0)} objects
          · Class A {fmtNum(cf.classA || 0)} · Class B {fmtNum(cf.classB || 0)} this month.
        </p>
      )}
      {cf.configured && cf.error && (
        <p className="adm-muted adm-small">Cloudflare API check failed: {cf.error} — showing Telnexa-tracked estimate.</p>
      )}
      {!cf.configured && (
        <p className="adm-muted adm-small">Optional: set CF_API_TOKEN + CF_ACCOUNT_ID on the server for real Cloudflare totals (R2-SETUP.md).</p>
      )}
      {showActions && (
        <>
          <div className="adm-r2-guard-form">
            <label className="adm-field">Alert thresholds (%)
              <input value={thresholds} onChange={(e) => setThresholds(e.target.value)}
                inputMode="numeric" aria-label="Alert thresholds percent" />
              <small>Comma list, e.g. 70, 85, 95</small>
            </label>
            <label className="adm-field">Hard guard at storage (%)
              <input value={guardAt} onChange={(e) => setGuardAt(e.target.value)}
                type="number" min="50" max="100" aria-label="Hard guard at storage percent" />
              <small>New uploads fall back to DB</small>
            </label>
          </div>
          <Toggle label="Hard guard (stop R2 uploads near the limit)"
            hint="ON: at the guard % images fall back to database storage; site never breaks"
            checked={hardGuard} onChange={setHardGuard} />
          <div className="adm-r2-actions">
            <button type="button" className="adm-btn adm-btn--primary" disabled={!!busy}
              onClick={() => act('r2settings', async () => {
                const d = await api('/api/admin/media/r2-usage/settings', {
                  method: 'PUT',
                  body: {
                    hardGuard,
                    guardAtPct: Number(guardAt),
                    thresholds: thresholds.split(',').map((x) => Number(x.trim())).filter(Boolean),
                  },
                });
                setMsg(d.message);
              })}>
              {busy === 'r2settings' ? 'Saving…' : 'Save guard settings'}
            </button>
            <button type="button" className="adm-btn" disabled={!!busy}
              onClick={() => act('r2check', async () => {
                const d = await api('/api/admin/media/r2-usage/check', { method: 'POST', body: {} });
                setMsg(d.message);
              })}>
              {busy === 'r2check' ? 'Checking…' : 'Check R2 usage now'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/* ---------- v11.4.0 Security + R2 images (Health & Security tabs) --- */
export function SecurityOverviewCard({ setError, showR2Actions = false }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [testUrl, setTestUrl] = useState('');
  const load = useCallback(() => {
    api('/api/admin/security/overview').then(setData).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);
  if (!data) return null;
  const r2 = data.r2 || {};
  const act = async (key, fn) => {
    setBusy(key); setMsg('');
    try { await fn(); } catch (e) { setMsg(e.message); if (setError) setError(e); }
    finally { setBusy(''); load(); }
  };
  const row = (label, value, ok) => (
    <li key={label}><span className={`adm-dot ${ok ? 'on' : ''}`} />
      <span className="grow"><strong>{label}</strong><small>{value}</small></span>
      <span className={`adm-badge ${ok ? 'adm-badge--ok' : 'adm-badge--bad'}`}>{ok ? 'OK' : 'Check'}</span></li>
  );
  return (
    <section className="adm-card">
      <h3>Security &amp; R2 image storage</h3>
      <ul className="adm-mini">
        {row('R2 images (images only)',
          r2.configured
            ? `${r2.provider} · bucket ${r2.bucket} · max ${r2.maxImageKb}KB/image · videos never go to R2`
            : `Not configured — images use database fallback. Missing: ${(r2.missing || []).join(', ') || 'MEDIA_S3_*'} (see R2-SETUP.md)`,
          r2.configured)}
        {row('Security headers',
          `CSP (YouTube allowed) · HSTS · frame-ancestors 'none' · nosniff · Referrer-Policy · camera/mic self-only`,
          data.headers?.contentSecurityPolicy)}
        {row('Failed logins (since restart)', `${data.counts.failedLogins} · new-device logins ${data.counts.newDeviceLogins}`, data.counts.failedLogins < 20)}
        {row('PIN lockouts', `${data.counts.pinLockouts} total · ${data.activePinLockouts.length} active now (5 wrong = 15 min)`, data.activePinLockouts.length === 0)}
        {row('Rate limiting', Object.entries(data.rateLimits || {}).map(([k, v]) => `${k}: ${v.blocked} blocked`).join(' · ') || 'on', true)}
      </ul>
      <R2UsageSection usage={data.r2Usage} busy={busy} act={act} setMsg={setMsg}
        showActions={showR2Actions} />
      {showR2Actions && (
        <>
          <div className="adm-r2-actions">
            <button type="button" className="adm-btn" disabled={!!busy || !r2.configured}
              onClick={() => act('test', async () => {
                const d = await api('/api/admin/media/r2-test', { method: 'POST', body: {} });
                setTestUrl(d.url); setMsg(d.message);
              })}>
              {busy === 'test' ? 'Uploading…' : 'Test R2 upload (tiny image)'}
            </button>
            <button type="button" className="adm-btn" disabled={!!busy || !r2.configured}
              onClick={async () => {
                if (!await confirmDialog('Move existing database images to R2? Images only — videos stay as links/DB. Safe to run again; already-moved images are skipped.')) return;
                act('migrate', async () => {
                  const d = await api('/api/admin/media/migrate-images', { method: 'POST', body: {} });
                  setMsg(d.report.message);
                });
              }}>
              {busy === 'migrate' ? 'Moving images…' : 'Move existing DB images to R2'}
            </button>
          </div>
          {!r2.configured && <p className="adm-muted">Set the MEDIA_S3_* env vars on Lightsail (R2-SETUP.md), redeploy, then these buttons unlock. Until then images keep working from the database.</p>}
          {testUrl && <p className="adm-muted adm-r2-url">Test image: <a href={testUrl} target="_blank" rel="noreferrer">{testUrl}</a></p>}
          {msg && <p className="adm-muted" role="status">{msg}</p>}
        </>
      )}
      {(data.recentFailedLogins || []).length > 0 && (
        <>
          <h4>Recent failed logins</h4>
          <ul className="adm-mini">{data.recentFailedLogins.slice(0, 5).map((e, i) => (
            <li key={i}><span className="grow">{e.email || 'unknown'}<small>{e.device || ''} · {e.ip || ''} · {fmtDT(e.at)}</small></span></li>
          ))}</ul>
        </>
      )}
      <p className="adm-muted adm-small">{data.note} Recent audit: {(data.audit || []).slice(0, 3).map((a) => a.action).join(', ') || 'none'}.</p>
    </section>
  );
}

/* ---------- 26 System health ---------- */
export function HealthTab({ setError }) {
  const { data, reload } = useLoad('/api/admin/health', setError);
  const [saver, setSaver] = useState(null);
  const [cleanupMsg, setCleanupMsg] = useState('');
  const [cleaning, setCleaning] = useState(false);
  const loadSaver = useCallback(() => {
    api('/api/admin/db-saver').then(setSaver).catch(() => {});
  }, []);
  useEffect(() => { loadSaver(); }, [loadSaver]);
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) reload(); }, 60000); return () => clearInterval(t); }, [reload]);
  const runCleanup = async () => {
    if (!await confirmDialog('Delete old analytics (90d+), audit (180d+), announcements (90d+) and strip old chat attachments? This frees database storage.')) return;
    setCleaning(true); setCleanupMsg('');
    try {
      const d = await api('/api/admin/db-saver/cleanup', { method: 'POST', body: {} });
      setCleanupMsg(`Cleanup done: ${d.result.analyticsDeleted} analytics, ${d.result.auditDeleted} audit, ${d.result.announcementsDeleted} announcements deleted, ${d.result.chatAttachmentsStripped} chat attachments stripped.`);
      loadSaver();
    } catch (e) { setCleanupMsg(e.message); } finally { setCleaning(false); }
  };
  if (!data) return <div className="adm-skel" />;
  const row = (label, value, ok) => (
    <li key={label}><span className={`adm-dot ${ok ? 'on' : ''}`} />
      <span className="grow"><strong>{label}</strong><small>{value}</small></span>
      <span className={`adm-badge ${ok ? 'adm-badge--ok' : 'adm-badge--bad'}`}>{ok ? 'OK' : 'Check'}</span></li>
  );
  return (
    <>
      <div className="adm-stats">
        <div className="adm-stat"><strong>v{data.version}</strong><span>Version</span></div>
        <div className="adm-stat"><strong>{Math.floor(data.uptimeSeconds / 3600)}h {Math.floor((data.uptimeSeconds % 3600) / 60)}m</strong><span>Uptime</span></div>
        <div className="adm-stat"><strong>{fmtNum(data.onlineNow)}</strong><span>Online now</span></div>
        <div className="adm-stat"><strong>{data.memory.rssMb} MB</strong><span>Memory (RSS)</span></div>
      </div>
      <section className="adm-card"><h3>Services</h3>
        <ul className="adm-mini">
          {row('Database', `${data.database.mode}${data.database.sizeBytes ? ` · ${Math.round(data.database.sizeBytes / 1048576)} MB` : ''}${data.database.error ? ` · ${data.database.error}` : ''}`, !data.database.error)}
          {row('YouTube API', data.youtube.configured
            ? `Configured · ~${fmtNum(data.youtube.quotaUnitsEstimateThisRun)} quota units this run. ${data.youtube.note}`
            : 'the YouTube API key not set — search/auto-sync limited', data.youtube.configured)}
          {row('Email', data.email.configured ? `Provider: ${data.email.provider}` : 'Not configured — set the Brevo API key + EMAIL_FROM on Render', data.email.configured)}
          {row('Push notifications', data.push.configured ? 'VAPID keys configured' : 'Not configured — add VAPID keys on Render', data.push.configured)}
          {row('Keep-alive ping', data.keepAlive.lastPingAt ? `Last ping ${fmtDT(data.keepAlive.lastPingAt)}` : data.keepAlive.note, !!data.keepAlive.lastPingAt)}
          {row('Stripe payments', data.billing?.stripe ? `${data.billing.stripe.configured ? data.billing.stripe.mode + ' mode' : 'Not set up'} · Ads ${data.billing.stripe.adsConfigured ? 'ready' : 'needs the Stripe secret key'} · Premium ${data.billing.stripe.premiumConfigured ? 'ready' : 'needs the Stripe price ID'} · Webhook ${data.billing.stripe.webhookUrls.ads}` : 'See Ad campaigns tab', !!data.billing?.stripe?.configured)}
          {row('Maintenance mode', data.flags.maintenance ? 'ON — users see maintenance page' : 'Off', !data.flags.maintenance)}
        </ul>
      </section>
      <SecurityOverviewCard setError={setError} showR2Actions />
      <SlowQueriesCard />
      <section className="adm-card"><h3>Database tables</h3>
        <ul className="adm-mini">{Object.entries(data.database.tables || {}).map(([t, n]) => (
          <li key={t}><span className="grow">{t}</span><strong>{n == null ? '—' : fmtNum(n)}</strong></li>
        ))}</ul>
      </section>
      {saver && (
        <section className="adm-card"><h3>Database quota-saver (Neon free)</h3>
          <ul className="adm-mini">
            {row('Saver mode', saver.saverEnabled ? 'ON — jobs batched, analytics aggregated, media cached, pool max 3' : 'OFF (DB_SAVER=0)', saver.saverEnabled)}
            {row('Database state', `${saver.db?.state || 'unknown'}${saver.db?.degradedSince ? ` since ${fmtDT(saver.db.degradedSince)}` : ''} · ${fmtNum(saver.db?.queries || 0)} queries this run · last query ${saver.db?.lastQueryAt ? fmtDT(saver.db.lastQueryAt) : '—'}`, !saver.db?.degraded)}
            {row('Neon free limits', `${saver.neonFree.computeCuHoursPerMonth} CU-hours/month · ${saver.neonFree.storageGb}GB storage · ${saver.neonFree.egressGbPerMonth}GB egress. ${saver.neonFree.note}`, true)}
            {row('Analytics buffer', `${saver.analytics.bufferedBuckets} buckets waiting · flush every ${saver.analytics.flushEveryMinutes} min · ${fmtNum(saver.analytics.totalQueued)} events queued this run`, true)}
          </ul>
          <h4>Background jobs (in-memory schedule)</h4>
          <ul className="adm-mini">{(saver.jobs || []).map((j) => (
            <li key={j.name}><span className="grow">{j.name}<small>every {j.intervalMinutes} min · next {fmtDT(j.nextDueAt)}{j.lastRunAt ? ` · last ${fmtDT(j.lastRunAt)}` : ''}{j.lastError ? ` · error: ${j.lastError}` : ''}</small></span><strong>{j.runs} runs</strong></li>
          ))}</ul>
          <h4>Storage report</h4>
          {saver.storage?.error
            ? <p className="adm-muted">{saver.storage.error}</p>
            : (<>
              <ul className="adm-mini">{(saver.storage?.tables || []).slice(0, 12).map((t) => (
                <li key={t.name}><span className="grow">{t.name}</span><strong>{t.rows == null ? '—' : fmtNum(t.rows)} rows · {t.sizeBytes == null ? '—' : `${(t.sizeBytes / 1048576).toFixed(2)} MB`}</strong></li>
              ))}</ul>
              {!!(saver.storage?.dataUrlFields || []).length && (<>
                <h4>Biggest uploaded-media fields (data URLs in DB)</h4>
                <ul className="adm-mini">{saver.storage.dataUrlFields.map((f) => (
                  <li key={f.field}><span className="grow">{f.field}</span><strong>{f.bytes == null ? '—' : `${(f.bytes / 1048576).toFixed(2)} MB`}</strong></li>
                ))}</ul>
              </>)}
            </>)}
          <h4>Retention cleanup</h4>
          <p className="adm-muted">Runs weekly automatically. Manual run deletes analytics older than 90 days, audit older than 180 days, announcements older than 90 days, and strips chat attachment uploads older than 90 days (message text kept).</p>
          <button type="button" className="adm-btn" onClick={runCleanup} disabled={cleaning}>
            {cleaning ? 'Cleaning…' : 'Run cleanup now'}
          </button>
          {cleanupMsg && <p className="adm-muted">{cleanupMsg}</p>}
          <ul className="adm-mini">{(saver.guidance || []).map((g) => (
            <li key={g}><span className="grow">{g}</span></li>
          ))}</ul>
        </section>
      )}
      <section className="adm-card"><h3>Recent server errors</h3>
        {data.recentErrors.length === 0 ? <p className="adm-muted">No errors recorded this run.</p> : (
          <ul className="adm-mini">{data.recentErrors.map((e, i) => (
            <li key={i}><span className="grow">{e.message}<small>{fmtDT(e.at)}</small></span></li>
          ))}</ul>
        )}
      </section>
    </>
  );
}

/* ---------- v8.1 Global user-side settings (for ALL users) ---------- */
export function GlobalSettingsTab({ setError, setNotice, can }) {
  const { data, reload, setData } = useLoad('/api/admin/settings', setError);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data?.settings) { const f = structuredClone(data.settings); f.ui = { design: 'glass', ...(f.ui || {}) }; setForm(f); } }, [data]);
  if (!data || !form) return <div className="adm-skel" />;
  const editable = can('settings.manage');
  const set = (group, key, value) => setForm((f) => ({
    ...f, [group]: { ...f[group], [key]: value },
  }));
  const save = async () => {
    if (form.features.maintenance && !data.settings.features.maintenance
      && !await confirmDialog('Turn maintenance mode ON for all normal users? Staff can still use everything.')) return;
    if ((form.ui?.design || 'glass') !== (data.settings.ui?.design || 'glass')
      && !await confirmDialog(form.ui.design === 'classic'
        ? 'Roll back to the Classic design for all users? The new Glass design will turn off everywhere, live.'
        : 'Switch all users to the new Glass design? It applies live everywhere.')) return;
    setBusy(true);
    try {
      const d = await api('/api/admin/settings', { method: 'PATCH', body: { settings: form } });
      if (d.approvalRequired) { setNotice(d.message); reload(); }
      else {
        setData({ ...data, settings: d.settings });
        setNotice('Global settings saved — applied live for all users, no redeploy needed.');
      }
    } catch (e) {
      if (e.data?.approvalRequired) setNotice(e.data.message);
      else setError(e);
      reload();
    } finally { setBusy(false); }
  };
  const field = (label, group, key, props = {}) => (
    <label className="adm-field" key={`${group}.${key}`}>{label}
      <input value={form[group][key] ?? ''} disabled={!editable} {...props}
        onChange={(e) => set(group, key,
          props.type === 'number' ? Number(e.target.value) : e.target.value)} />
      {props.hint && <small>{props.hint}</small>}
    </label>
  );
  const select = (label, group, key, options) => (
    <label className="adm-field" key={`${group}.${key}`}>{label}
      <select value={form[group][key]} disabled={!editable}
        onChange={(e) => set(group, key, e.target.value)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
  const toggle = (label, hint, group, key) => (
    <Toggle key={`${group}.${key}`} label={label} hint={hint}
      checked={!!form[group][key]}
      onChange={(on) => editable && set(group, key, on)} />
  );
  const flagDefs = (data.flagDefs || []).filter((f) => f.key !== 'maintenance');
  return (
    <>
      <section className="adm-card">
        <h3>How this works</h3>
        <p className="adm-muted" style={{ margin: 0 }}>
          These settings control the user side for <strong>everyone</strong> and apply live.
          Precedence: admin force &gt; user preference &gt; admin default — so defaults
          below only affect users who have not chosen their own, while forced
          switches (maintenance, features off, logo overlay force on/off) win over everyone.
          {!editable && ' You can view these, but need the Global settings permission to change them.'}
        </p>
      </section>

      <section className="adm-card">
        <h3>Site</h3>
        <div className="adm-form-grid">
          {field('Site name', 'site', 'name', { placeholder: 'Telnexa' })}
          {field('Support email', 'site', 'supportEmail', { type: 'email', placeholder: 'support@example.com' })}
          {field('Site logo URL', 'site', 'logoUrl', { placeholder: 'https://… (blank = default mark)' })}
          {field('Footer text', 'site', 'footerText', { placeholder: 'Shown at the bottom of the app' })}
        </div>
      </section>

      <section className="adm-card">
        <h3>Design</h3>
        <p className="adm-muted" style={{ marginTop: 0 }}>
          User-side look for everyone. <strong>New Glass</strong> is the premium
          glass + ambience design. <strong>Classic</strong> rolls back to the
          previous design instantly — no redeploy, applies live.
        </p>
        <div className="adm-form-grid">
          {select('Design: New Glass / Classic (rollback)', 'ui', 'design', [
            ['glass', 'New Glass — premium glass + ambience'],
            ['classic', 'Classic — previous design (rollback)'],
          ])}
        </div>
        <p className="adm-muted">
          Currently saved: <strong>{data.settings.ui?.design === 'classic' ? 'Classic (rollback)' : 'New Glass'}</strong>
          {' '}— pick above and press “Save global settings” below; you will be asked to confirm.
        </p>
      </section>

      <section className="adm-card">
        <h3>Features for all users</h3>
        {flagDefs.map((f) => toggle(f.label, f.hint, 'features', f.key))}
        <div className="adm-form-grid" style={{ marginTop: 12 }}>
          {select('Channel logo overlay on videos', 'features', 'logoOverlay', [
            ['on', 'On — each channel decides in Studio'],
            ['force-on', 'Force ON for every channel'],
            ['force-off', 'Force OFF for everyone'],
          ])}
        </div>
        {toggle('Maintenance mode', 'Normal users see the maintenance page; staff bypass', 'features', 'maintenance')}
        <label className="adm-field">Maintenance message
          <textarea className="adm-input" rows={2} value={form.maintenanceMessage}
            disabled={!editable}
            onChange={(e) => setForm((f) => ({ ...f, maintenanceMessage: e.target.value }))} />
        </label>
      </section>

      <section className="adm-card">
        <h3>User defaults</h3>
        <p className="adm-muted adm-small">Starting point for new / undecided users. Their own choices still win.</p>
        <div className="adm-form-grid">
          {select('Default theme', 'defaults', 'themeMode', [['dark', 'Dark'], ['light', 'Light']])}
          {select('Default accent', 'defaults', 'accent', [
            ['violet', 'Cinema teal'], ['cyan', 'Cyan'], ['amber', 'Amber'],
            ['emerald', 'Emerald'], ['rose', 'Rose'],
          ])}
          {select('Default quality', 'defaults', 'quality', [
            ['auto', 'Auto'], ['360', '360p'], ['480', '480p'], ['720', '720p'], ['1080', '1080p'],
          ])}
          {select('Guide density', 'defaults', 'guideDensity', [
            ['comfortable', 'Comfortable'], ['compact', 'Compact'],
          ])}
        </div>
        {toggle('Captions on by default', 'YouTube captions start on for new accounts', 'defaults', 'captions')}
        {toggle('Data saver by default', 'Cap quality to save data until the user changes it', 'defaults', 'dataSaver')}
        {toggle('Notifications on by default', 'New uploads, reminders and announcements', 'defaults', 'notifications')}
      </section>

      <section className="adm-card">
        <h3>Limits</h3>
        <p className="adm-muted adm-small">0 = unlimited. Enforced on the server, not just hidden in the app.</p>
        <div className="adm-form-grid">
          {field('Max channels per user', 'limits', 'maxChannelsPerUser', { type: 'number', min: 0 })}
          {field('Max shows per channel', 'limits', 'maxShowsPerChannel', { type: 'number', min: 0 })}
          {field('Max auto-sync follows per user', 'limits', 'maxAutoSyncFollows', { type: 'number', min: 0 })}
          {field('Upload size limit (KB)', 'limits', 'uploadSizeKb', { type: 'number', min: 50, max: 5120 })}
        </div>
      </section>

      <section className="adm-card">
        <h3>Home page</h3>
        {toggle('Featured channels row', 'Admin-featured channels on home', 'home', 'featuredRow')}
        {toggle('Banners & notices', 'Homepage banners from Banners tab', 'home', 'banners')}
        {toggle('Continue watching row', 'Resume row on home', 'home', 'continueWatching')}
        {toggle('Recommendations rows', 'Favourite and recent channel rows on home', 'home', 'recommendations')}
        {toggle('Offers & announcements section', 'Ads/offers/announcements carousel on homepage (Homepage offers tab)', 'home', 'offers')}
      </section>

      <section className="adm-card">
        <h3>Staff clock-in & face scan</h3>
        {toggle('Clock-in required for staff area', 'Employees cannot open admin until clocked in (super admin exempt)', 'staff', 'clockInRequired')}
        {toggle('Face scan for clock in/out', 'Employees register their face once, then scan to clock in AND out. Admin can grant a one-time bypass or reset a face in Attendance control.', 'staff', 'faceClockRequired')}
        <div className="adm-form-grid">
          {field('Face match threshold (0.3 strict – 0.7 loose)', 'staff', 'faceThreshold', { type: 'number', min: 0.3, max: 0.7, step: 0.05 })}
        </div>
      </section>

      <section className="adm-card">
        <h3>Premium plan</h3>
        {toggle('Premium enabled', 'Users can buy/redeem Premium in Profile', 'premium', 'enabled')}
        {toggle('Premium-only channels', 'Premium users can mark channels premium-only in Studio', 'premium', 'premiumOnlyChannels')}
        <div className="adm-form-grid">
          {field('Price label', 'premium', 'priceLabel', { placeholder: '£4.99/month' })}
          {field('Days per payment', 'premium', 'planDays', { type: 'number', min: 1, max: 366 })}
          {field('Premium limit multiplier', 'premium', 'limitMultiplier', { type: 'number', min: 1, max: 100 })}
        </div>
        <p className="adm-muted adm-small">
          Stripe checkout needs the Stripe secret key + the Stripe price ID on Render.
          Without them, users see a clear message and promo codes still work.
        </p>
      </section>

      <section className="adm-card"><h3>v10.9 Cricket / Takeover / Ads / Background</h3>
{toggle('Live Score','Score card, reactions, follow','v109','cricket')}
{toggle('SportScore free live scores','Football/basketball/cricket/tennis auto scores, no key; pick sports in Live Score tab; credit link shown','v109','sportScoreEnabled')}
{toggle('Birthday / festival takeover','Fullscreen celebrations','v109','takeover')}
{toggle('Channel trailer maker','Studio 15s trailer','v109','trailerMaker')}
{toggle('Ad system','Advertiser apply/pay/rotation','v109','ads')}
{toggle('Catch-up timeline previews','Hover/drag thumbnails','v109','catchupPreviews')}
{toggle('Premium background play','Screen-off play for premium','v109','backgroundPlay')}
{toggle('Live TV info box on click','Tap screen shows channel info','v109','liveInfoBox')}
{toggle('Premium ad-free','Premium users see no ads','v109','premiumAdFree')}
{toggle('Ad approval required after payment','Off = auto-live after verified payment','v109','adApprovalRequired')}
<div className="adm-form-grid">{field('Ad £ per 1000 impressions','v109','adPer1000Gbp',{type:'number'})}{field('Ad £ per day','v109','adPerDayGbp',{type:'number'})}{field('Ad frequency cap / hour','v109','adFrequencyCapPerHour',{type:'number'})}{field('Skip ad after seconds','v109','adSkipAfterSec',{type:'number'})}</div></section>
<section className="adm-card"><h3>v10.10 Advanced remote access</h3>
{toggle('Advanced remote (master)','Devices, permissions, locks, scenes, security','v1010','advancedRemote')}
{toggle('Device manager','Paired TVs/phones, rename, revoke, sessions','v1010','deviceManager')}
{toggle('Remote permissions','Per person/guest channel/volume/guide/premium/kids','v1010','remotePermissions')}
{toggle('Lock modes','Owner / kids PIN / party / approve-request','v1010','lockModes')}
{toggle('Multi-TV','Switcher, send channel, all TVs sync','v1010','multiTv')}
{toggle('Remote scenes','Movie Night / Kids / News + scheduled scenes','v1010','scenes')}
{toggle('Find my TV / ping','Big flashing code + ping back','v1010','findRemote')}
{toggle('Touchpad + cursor','Swipe, air-mouse cursor, type to TV search','v1010','touchpad')}
{toggle('Remote health','Latency, quality, last ack, reconnect','v1010','remoteHealth')}
{toggle('Remote security','Rotating pairing code, rate limits, alerts, audit','v1010','remoteSecurity')}
</section><section className="adm-card"><h3>AI Employees (v10.11)</h3>
{toggle('AI TEAM','8 AI employees in Admin — reports, drafts, flags, Approval Inbox','v1011','aiEmployees')}
{toggle('Daily AI briefing','Operations briefing once a day (piggybacks, DB-saver friendly)','v1011','dailyBriefing')}
<div className="adm-form-grid">{field('Briefing hour (London, 0-23)','v1011','briefingHour',{type:'number'})}</div>
</section>
<section className="adm-card"><h3>v11.1 Advance UX</h3>
{toggle('Universal search (Ctrl K)','Search channels + jump anywhere from any page','v111','commandPalette')}
{toggle('My List','Save channels for later, shown in Jump back in','v111','myList')}
{toggle('Welcome tour','First-visit walkthrough for new users','v111','onboarding')}
{toggle('Offline / reconnect banner','Clear message when connection drops and returns','v111','offlineBanner')}
{toggle('Jump back in row','Continue watching + My List on home','v111','jumpBackIn')}
{toggle('Install Telnexa prompt','Polite PWA install card (7-day snooze)','v111','installPrompt')}
</section>
<section className="adm-card">
        <h3>Telnexa AI (built-in) & uploaders</h3>
        <p className="adm-muted adm-small">
          AI works with no AI key (built-in smart engine). Provider split:
          <strong> Media AI = Gemini</strong> (channel logos, banners, poster/offer images —
          set the Gemini key on Lightsail; image output needs a paid-tier Gemini key,
          built-in SVG/collage fallback until then).
          <strong> Text AI = Groq / built-in</strong> (channel plans, writer, search, help).
          Keys live on the server only, never in chat or GitHub — see GEMINI-SETUP.md.
          Studio is shown only to uploaders; existing channel owners/editors
          and staff are grandfathered automatically.
        </p>
        {toggle('AI enabled (all AI features)', 'Master switch for Telnexa AI', 'ai', 'enabled')}
        {toggle('AI channel generator', 'Create a whole channel from an idea in Studio', 'ai', 'channelGenerator')}
        {toggle('AI auto-fill', 'Auto-add shows to existing channels, daily/weekly top-ups', 'ai', 'autoFill')}
        {toggle('AI recommendations', 'For-you row on home', 'ai', 'recommendations')}
        {toggle('AI smart search', 'Natural-language search on home', 'ai', 'smartSearch')}
        {toggle('AI writer', 'Descriptions, tags, schedule optimiser, announcement writer', 'ai', 'writer')}
        {toggle('AI analytics insights', 'Plain-English summary in Analytics', 'ai', 'insights')}
        {toggle('AI help assistant', 'How-to answers, Hinglish aware', 'ai', 'helpAssistant')}
        {toggle('AI cleanup suggestions', 'Duplicate / low-quality show checks in Studio', 'ai', 'cleanup')}
        {toggle('AI what-to-watch chat', 'Chat picks from line-up + Store, Hinglish aware', 'ai', 'whatToWatch')}
        {toggle('AI subtitle translate', 'English/Hindi/Gujarati captions for custom sources + YouTube track language', 'ai', 'subtitles')}
        {toggle('AI channel health score', 'Studio score with one-tap fixes; admin worst-first list', 'ai', 'channelHealth')}
        {toggle('AI best-time poster', 'Learns peak viewing hours, pins shows there', 'ai', 'bestTime')}
        {toggle('AI title fixer', 'Bulk-clean clickbait titles, episode numbering, undo', 'ai', 'titleFixer')}
        {toggle('AI duplicate + broken checker', 'Dead/private videos, duplicates, duration repair, weekly auto-check', 'ai', 'linkChecker')}
        {toggle('AI playlist-to-channel', 'Paste playlist/channel/links, AI groups into themed channels', 'ai', 'playlistChannels')}
        {toggle('AI staff scheduler', 'Auto weekly rota from availability, leave, fairness', 'ai', 'staffScheduler')}
        {toggle('Smart AI brain (Gemini/Groq)', 'Real AI channel plan from Hinglish ideas; built-in fallback. Keys: a Gemini key / a Groq key on server only', 'ai', 'smartBrain')}
        {toggle('Smart show scoring', 'Score by views/likes/duration/freshness, penalise clickbait/Shorts/live', 'ai', 'smartScoring')}
        {toggle('Series order', 'Detect episodes/parts, play in sequence, dedupe near-duplicates', 'ai', 'seriesOrder')}
        {toggle('Logo + banner maker', 'Premium SVG logo/banner styles in Studio', 'ai', 'logoMaker')}
        {toggle('Name writer', '5 name options, tagline, description, tags', 'ai', 'nameWriter')}
        {toggle('AI auto-refresh', 'Weekly refresh replaces low-score shows, approve or full-auto, undo', 'ai', 'autoRefresh')}
        {toggle('Premium channel builder', 'AI premium/free suggestion, price, free preview shows', 'ai', 'premiumBuilder')}
        {toggle('Uploader approval required', 'Off = instant self-serve opt-in. On = admin approves each request in Users.', 'uploader', 'approvalRequired')}
      </section>

      {editable && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button type="button" className="adm-btn adm-btn--primary" disabled={busy} onClick={save}>
            {busy ? 'Saving…' : 'Save global settings'}
          </button>
          <button type="button" className="adm-btn" disabled={busy}
            onClick={() => setForm(structuredClone(data.settings))}>
            Reset changes
          </button>
        </div>
      )}
    </>
  );
}
