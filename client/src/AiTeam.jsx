import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import './ai-team.css';

/**
 * v10.11 Admin → AI TEAM. Eight AI employees who operate Telnexa with
 * real-data reports/drafts/flags. Major actions always wait in the
 * Approval Inbox — autonomy can never bypass it.
 */
const AUTONOMY_LABEL = {
  suggest: 'Suggest only',
  approval: 'Approval for actions',
  'auto-safe': 'Auto-safe (report/draft/flag)',
};
const STATUS_LABEL = {
  queued: 'Queued', working: 'Working', waiting: 'Waiting approval',
  done: 'Done', failed: 'Failed',
};
const EXAMPLES = [
  'Sab kuch morning briefing do',
  'Channel health check karo, duplicate shows batao',
  'Instagram reel caption aur 7 din calendar banao',
  'Ads CTR aur fraud check karo',
  'Premium churn aur system health report do',
  'YouTube par kids cartoon channels dhundo',
];
const fmt = (iso) => (iso
  ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  : '—');

function EmployeeCard({ emp, scopes, canManage, onSave, busy }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(null);
  const start = () => {
    setForm({
      name: emp.name, role: emp.role, colour: emp.colour,
      onDuty: emp.onDuty, autonomy: emp.autonomy,
      permissions: [...emp.permissions],
      shift: { ...emp.shift, days: [...(emp.shift?.days || [])] },
    });
    setOpen(true);
  };
  const togglePerm = (p) => setForm((f) => ({
    ...f,
    permissions: f.permissions.includes(p)
      ? f.permissions.filter((x) => x !== p) : [...f.permissions, p],
  }));
  const perf = emp.performance || {};
  return (
    <article className="ait-card">
      <header>
        <span className="ait-avatar" style={{ background: emp.colour }}>
          {emp.emoji || emp.name.slice(0, 1)}
        </span>
        <div className="ait-card-head">
          <strong>{emp.name}</strong>
          <span>{emp.role}</span>
        </div>
        <span className={`ait-duty ${emp.dutyNow ? 'on' : 'off'}`}>
          {emp.dutyNow ? '● On duty' : '○ Off duty'}
        </span>
      </header>
      <p className="ait-blurb">{emp.blurb}</p>
      <div className="ait-meta">
        <span>Autonomy: <b>{AUTONOMY_LABEL[emp.autonomy] || emp.autonomy}</b></span>
        <span>Shift: <b>{emp.shift?.mode === 'hours' ? `${emp.shift.start}–${emp.shift.end}` : 'Always'}</b></span>
        <span>Open tasks: <b>{emp.openTasks || 0}</b></span>
      </div>
      <div className="ait-perf">
        <span>{perf.done || 0} done</span>
        <span>{perf.waiting || 0} waiting</span>
        <span>{perf.failed || 0} failed</span>
        <span>{perf.successRate == null ? '—' : `${perf.successRate}%`} success</span>
        <span>{perf.drafts || 0} drafts · {perf.flags || 0} flags</span>
      </div>
      <div className="ait-scopes">
        {emp.permissions.map((p) => <span key={p}>{p}</span>)}
      </div>
      {canManage && !open && (
        <button type="button" className="ait-btn ghost" onClick={start}>Edit profile</button>
      )}
      {open && form && (
        <div className="ait-editor">
          <label>Name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>Role<input value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} /></label>
          <label>Avatar colour<input type="color" value={form.colour} onChange={(e) => setForm({ ...form, colour: e.target.value })} /></label>
          <label>Autonomy
            <select value={form.autonomy} onChange={(e) => setForm({ ...form, autonomy: e.target.value })}>
              {Object.entries(AUTONOMY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="ait-check">
            <input type="checkbox" checked={form.onDuty}
              onChange={(e) => setForm({ ...form, onDuty: e.target.checked })} /> On duty
          </label>
          <label>Shift
            <select value={form.shift.mode}
              onChange={(e) => setForm({ ...form, shift: { ...form.shift, mode: e.target.value } })}>
              <option value="always">Always on</option>
              <option value="hours">Set hours (London)</option>
            </select>
          </label>
          {form.shift.mode === 'hours' && (
            <div className="ait-shift-times">
              <input type="time" value={form.shift.start}
                onChange={(e) => setForm({ ...form, shift: { ...form.shift, start: e.target.value } })} />
              <span>to</span>
              <input type="time" value={form.shift.end}
                onChange={(e) => setForm({ ...form, shift: { ...form.shift, end: e.target.value } })} />
            </div>
          )}
          <fieldset>
            <legend>Permissions / scopes</legend>
            <div className="ait-perm-grid">
              {scopes.map((p) => (
                <label key={p} className="ait-check">
                  <input type="checkbox" checked={form.permissions.includes(p)}
                    onChange={() => togglePerm(p)} /> {p}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="ait-actions">
            <button type="button" className="ait-btn primary" disabled={busy}
              onClick={async () => { await onSave(emp.key, form); setOpen(false); }}>
              Save profile
            </button>
            <button type="button" className="ait-btn ghost" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
    </article>
  );
}

export default function AiTeamTab({ setError, setNotice, can }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [assignee, setAssignee] = useState('manager');
  const [lastTask, setLastTask] = useState(null);
  const canManage = can('ai_team.manage');
  const canApprove = can('ai_team.approve');

  const load = useCallback(async () => {
    try {
      const d = await api('/api/admin/ai-team');
      setData(d);
    } catch (e) { setError(e); } finally { setLoading(false); }
  }, [setError]);
  useEffect(() => { load(); }, [load]);

  const giveTask = async (taskText = text) => {
    const t = String(taskText || '').trim();
    if (!t) return;
    setBusy(true);
    try {
      const d = await api('/api/admin/ai-team/tasks', {
        method: 'POST', body: { text: t, employeeKey: assignee },
      });
      setLastTask(d.task);
      setText('');
      setNotice(d.task.status === 'waiting'
        ? 'Task done — major action is waiting in the Approval Inbox.'
        : `Task ${d.task.status}: ${d.task.employeeName} handled it.`);
      await load();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const decide = async (approval, approve) => {
    setBusy(true);
    try {
      const d = await api(`/api/admin/ai-team/approvals/${approval.id}/decide`, {
        method: 'POST', body: { approve },
      });
      setNotice(d.note || (approve ? 'Approved.' : 'Rejected.'));
      await load();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const saveProfile = async (key, form) => {
    setBusy(true);
    try {
      await api(`/api/admin/ai-team/employees/${key}`, { method: 'PATCH', body: form });
      setNotice('AI employee profile saved.');
      await load();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const runTask = async (task) => {
    setBusy(true);
    try {
      const d = await api(`/api/admin/ai-team/tasks/${task.id}/run`, { method: 'POST', body: {} });
      setLastTask(d.task);
      await load();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  if (loading) return <p className="ait-loading">Loading AI TEAM…</p>;
  if (!data) return <p className="ait-loading">AI TEAM could not load. Check Global Settings → AI Employees.</p>;
  const employees = data.employees || [];
  const tasks = data.tasks || [];
  const approvals = data.approvals || [];
  const pending = approvals.filter((a) => a.status === 'pending');
  const counts = ['queued', 'working', 'waiting', 'done', 'failed']
    .map((s) => [s, tasks.filter((t) => t.status === s).length]);

  return (
    <div className="ait">
      <section className="ait-hero">
        <div>
          <h2>🤖 AI TEAM</h2>
          <p>
            8 AI employees operate Telnexa with real-data reports, drafts and flags.
            Reports/drafts are <b>internal only</b> — approving one never publishes
            a homepage offer. Only explicit homepage publish / post / send / delete /
            ban / refund / price tasks wait in the Approval Inbox.
          </p>
          <p className="ait-brain">
            AI brain: {data.ai?.label || 'Built-in (no key needed)'}
            {data.ai?.providers?.length ? '' : ' · add GROQ_API_KEY/GEMINI_API_KEY later for polished summaries'}
          </p>
        </div>
        <div className="ait-stats">
          <span><b>{employees.filter((e) => e.dutyNow).length}/8</b> on duty</span>
          <span><b>{data.pendingApprovals || 0}</b> approvals waiting</span>
          {counts.map(([s, n]) => <span key={s}><b>{n}</b> {s}</span>)}
        </div>
      </section>

      {canManage && (
        <section className="ait-panel ait-give">
          <h3>Give a task (English / Hinglish)</h3>
          <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)}
            placeholder="e.g. Channel health check karo, duplicate shows batao — ya Instagram calendar banao" />
          <div className="ait-give-row">
            <select value={assignee} onChange={(e) => setAssignee(e.target.value)} aria-label="Assign to">
              <option value="manager">Operations Manager (auto-route)</option>
              {employees.map((e) => (
                <option key={e.key} value={e.key}>{e.name} — {e.role}</option>
              ))}
            </select>
            <button type="button" className="ait-btn primary" disabled={busy || !text.trim()}
              onClick={() => giveTask()}>
              {busy ? 'Working…' : 'Give task'}
            </button>
          </div>
          <div className="ait-examples">
            {EXAMPLES.map((ex) => (
              <button key={ex} type="button" disabled={busy} onClick={() => giveTask(ex)}>{ex}</button>
            ))}
          </div>
          {lastTask && (
            <div className="ait-report">
              <strong>{lastTask.employeeName} · {STATUS_LABEL[lastTask.status] || lastTask.status}</strong>
              {lastTask.routeReason && <p className="ait-muted">{lastTask.routeReason}</p>}
              {lastTask.error && <p className="ait-error">{lastTask.error}</p>}
              {lastTask.report && (
                <>
                  <p>{lastTask.report.summary}</p>
                  {lastTask.aiSummary?.text && <p className="ait-ai">✨ {lastTask.aiSummary.text}</p>}
                  <ul>{(lastTask.report.lines || []).map((l, i) => <li key={i}>{l}</li>)}</ul>
                </>
              )}
            </div>
          )}
        </section>
      )}

      <section>
        <h3 className="ait-h">AI employees</h3>
        <div className="ait-grid">
          {employees.map((emp) => (
            <EmployeeCard key={emp.key} emp={emp} scopes={data.scopes || []}
              canManage={canManage} onSave={saveProfile} busy={busy} />
          ))}
        </div>
      </section>

      <section className="ait-panel">
        <h3>✅ Approval Inbox {pending.length ? `(${pending.length} waiting)` : ''}</h3>
        {!approvals.length && <p className="ait-muted">No approvals yet. Major actions will wait here — nothing runs without you.</p>}
        {approvals.map((a) => (
          <div key={a.id} className={`ait-approval ${a.status}`}>
            <div>
              <strong>{a.label}</strong>
              <p className="ait-muted">
                From {a.employeeName || a.employeeKey} · {fmt(a.requestedAt)} · {a.status}
                {a.executionNote ? ` · ${a.executionNote}` : ''}
              </p>
            </div>
            {a.status === 'pending' && canApprove && (
              <div className="ait-actions">
                <button type="button" className="ait-btn primary" disabled={busy}
                  onClick={() => decide(a, true)}>Approve</button>
                <button type="button" className="ait-btn danger" disabled={busy}
                  onClick={() => decide(a, false)}>Reject</button>
              </div>
            )}
            {a.status === 'pending' && !canApprove && (
              <span className="ait-muted">Needs ai_team.approve permission</span>
            )}
          </div>
        ))}
      </section>

      <section className="ait-panel">
        <h3>📋 Internal reports & drafts (never published)</h3>
        {data.hiddenLegacyOffers > 0 && (
          <p className="ait-muted">{data.hiddenLegacyOffers} mistaken AI homepage offer(s) auto-hidden by v11.2 cleanup.</p>
        )}
        {canManage && (
          <button type="button" className="ait-btn ghost" disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const d = await api('/api/admin/ai-team/cleanup-offers', { method: 'POST', body: {} });
                setNotice(d.note); await load();
              } catch (e) { setError(e); } finally { setBusy(false); }
            }}>
            Hide mistaken AI homepage offers
          </button>
        )}
        {!(data.reports || []).length && <p className="ait-muted">No internal reports yet — give a task above; its report lands here and in Tasks.</p>}
        {(data.reports || []).map((r) => (
          <details key={r.id} className="ait-task">
            <summary><span>{r.title}</span><span className="ait-muted">{r.employeeName} · {fmt(r.createdAt)} · internal</span></summary>
            <p>{r.summary}</p>
            <ul>{(r.lines || []).map((l, i) => <li key={i}>{l}</li>)}</ul>
          </details>
        ))}
      </section>

      <div className="ait-two">
        <section className="ait-panel">
          <h3>Tasks</h3>
          {!tasks.length && <p className="ait-muted">No tasks yet — give the team its first job above.</p>}
          {tasks.map((t) => (
            <details key={t.id} className="ait-task">
              <summary>
                <span className={`ait-pill ${t.status}`}>{STATUS_LABEL[t.status] || t.status}</span>
                <span>{t.text}</span>
                <span className="ait-muted">{t.employeeName} · {fmt(t.createdAt)}</span>
              </summary>
              {t.routeReason && <p className="ait-muted">{t.routeReason}</p>}
              {t.error && <p className="ait-error">{t.error}</p>}
              {t.report && (
                <>
                  <p>{t.report.summary}</p>
                  <ul>{(t.report.lines || []).map((l, i) => <li key={i}>{l}</li>)}</ul>
                </>
              )}
              <p className="ait-muted">
                Lifecycle: {(t.transitions || []).map((x) => x.status).join(' → ') || t.status}
              </p>
              {canManage && ['queued', 'failed'].includes(t.status) && (
                <button type="button" className="ait-btn ghost" disabled={busy}
                  onClick={() => runTask(t)}>Run now</button>
              )}
            </details>
          ))}
        </section>
        <section className="ait-panel">
          <h3>Activity & audit</h3>
          {!(data.activity || []).length && <p className="ait-muted">No AI activity yet.</p>}
          {(data.activity || []).map((a) => (
            <p key={a.id} className="ait-activity">
              <span className="ait-muted">{fmt(a.at)}</span> {a.message}
            </p>
          ))}
        </section>
      </div>
    </div>
  );
}
