import { useEffect, useState } from 'react';
import { api, getToken, getDeviceId, API_BASE } from './api.js';

/* v10.10 strong ads: advertiser dashboard + admin moderation queue. */
const gbp = (n) => `£${Number(n || 0).toFixed(2)}`;
export const adDeviceId = getDeviceId;

function Bars({ byDay }) {
  if (!byDay?.length) return <p className="adv-sub">No counted views yet — chart appears after the first viewable impression.</p>;
  const max = Math.max(1, ...byDay.map((d) => d.impressions));
  return (
    <div className="ad-chart" role="img" aria-label="Impressions per day chart">
      {byDay.slice(-14).map((d) => (
        <div key={d.day} className="ad-chart-col" title={`${d.day}: ${d.impressions} views, ${d.clicks} clicks`}>
          <i style={{ height: `${Math.max(4, (d.impressions / max) * 100)}%` }} />
          <span>{d.day.slice(5)}</span>
        </div>
      ))}
    </div>
  );
}

export function AdvertiserDashboard({ mine, reload, pay, bypass, canBypass, setMsg }) {
  const [invoice, setInvoice] = useState(null);
  if (!mine?.length) {
    return <div className="ad-empty"><strong>📺 No campaigns yet</strong><p className="adv-sub">Apply above and your campaign will appear here with live views, clicks, CTR, spent amount and invoice.</p></div>;
  }
  const act = async (fn, msg) => {
    try { await fn(); if (msg) setMsg(msg); reload(); } catch (e) { setMsg(e.message); }
  };
  const downloadCsv = async (ad) => {
    try {
      const token = getToken();
      const r = await fetch(`${API_BASE}/api/ads/${ad.id}/stats.csv`,
        { headers: token ? { authorization: `Bearer ${token}` } : {} });
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `telnexa-ad-${ad.id}.csv`; a.click();
    } catch (e) { setMsg(e.message); }
  };
  return (
    <div className="ad-dashboard">
      {mine.map((ad) => {
        const s = ad.stats || {};
        return (
          <article key={ad.id} className="panel adv-myad ad-card">
            <header>
              <b>{ad.title}</b>
              <span className={`ad-status st-${ad.status}`}>{ad.status.replace('_', ' ')}</span>
              <span>{ad.paymentStatus} · {gbp(ad.amountGbp)}</span>
              {ad.paymentStatus === 'paid_bypass' && <span>· bypassed by admin (£0)</span>}
              {ad.rejectionReason && <span className="ad-reject">Rejected: {ad.rejectionReason}</span>}
            </header>
            <div className="ad-kpis">
              <div><strong>{s.impressions ?? ad.impressionsServed ?? 0}</strong><span>viewable views</span></div>
              <div><strong>{s.clicks ?? ad.clicks ?? 0}</strong><span>clicks</span></div>
              <div><strong>{s.ctr ?? 0}%</strong><span>CTR</span></div>
              <div><strong>{gbp(s.cpmGbp)}</strong><span>effective CPM</span></div>
              <div><strong>{s.skipRate ?? 0}%</strong><span>skip rate</span></div>
              <div><strong>{s.viewThroughRate ?? 0}%</strong><span>watched through</span></div>
              <div><strong>{gbp(s.spentGbp)}</strong><span>spent</span></div>
              <div><strong>{s.remainingImpressions ?? '—'}</strong><span>views left</span></div>
            </div>
            <Bars byDay={s.byDay} />
            {s.ab && (s.ab.a.impressions || s.ab.b.impressions) > 0 && ad.creativeB && (
              <p className="adv-sub">A/B test — A: {s.ab.a.impressions} views, {s.ab.a.ctr}% CTR ·
                B: {s.ab.b.impressions} views, {s.ab.b.ctr}% CTR
                {s.ab.winner ? ` · 🏆 Winner: Creative ${s.ab.winner}` : ' · winner after 100 views each'}</p>
            )}
            <p className="adv-sub">
              {ad.dayparts?.length ? `Daypart: ${ad.dayparts.join(', ')} · ` : ''}
              {ad.dailyCapImpressions ? `Daily cap ${ad.dailyCapImpressions} · ` : ''}
              {ad.dailyBudgetGbp ? `Daily budget ${gbp(ad.dailyBudgetGbp)} · ` : ''}
              Frequency cap {ad.frequencyCapPerHour || 3}/hour/user
            </p>
            <div className="ad-actions">
              {ad.status === 'draft' && (
                <button onClick={() => act(() => api(`/api/ads/${ad.id}/submit`, { method: 'POST', body: {} }), 'Submitted — pay to activate.')}>Submit draft</button>
              )}
              {!['paid', 'paid_bypass'].includes(ad.paymentStatus) && ad.status !== 'draft' && (
                <button onClick={() => pay(ad)}>Pay &amp; activate</button>
              )}
              {canBypass && !['paid', 'paid_bypass'].includes(ad.paymentStatus) && ad.status !== 'draft' && (
                <button onClick={() => bypass(ad)}>👑 Admin: bypass payment &amp; activate</button>
              )}
              {ad.status === 'active' && (
                <button onClick={() => act(() => api(`/api/ads/${ad.id}/pause`, { method: 'POST', body: {} }), 'Campaign paused.')}>Pause</button>
              )}
              {ad.status === 'paused' && (
                <button onClick={() => act(() => api(`/api/ads/${ad.id}/pause`, { method: 'POST', body: { paused: false } }), 'Campaign resumed.')}>Resume</button>
              )}
              <button onClick={() => downloadCsv(ad)}>⬇ CSV stats</button>
              <button onClick={async () => {
                try { setInvoice((await api(`/api/ads/${ad.id}/invoice`)).invoice); }
                catch (e) { setMsg(e.message); }
              }}>🧾 Invoice / receipt</button>
            </div>
          </article>
        );
      })}
      {invoice && (
        <article className="panel ad-invoice" id="ad-invoice">
          <h3>🧾 {invoice.invoiceNumber}</h3>
          <p>{invoice.business} · {invoice.contactName} · {invoice.contactEmail}</p>
          <p>Campaign: <b>{invoice.title}</b> · {invoice.status} / {invoice.paymentStatus}</p>
          <p>Amount: <strong>{gbp(invoice.amountGbp)}</strong>
            {invoice.bypassedAmountGbp ? ` (bypassed ${gbp(invoice.bypassedAmountGbp)})` : ''}
            {' '}· {invoice.impressionsBooked} views · {invoice.days} days</p>
          {invoice.creditNote && <p>Credit note: {gbp(invoice.creditNote.amountGbp)} — {invoice.creditNote.reason}</p>}
          {invoice.stats && <p>Delivered: {invoice.stats.impressions} viewable views,
            {' '}{invoice.stats.clicks} clicks, {invoice.stats.ctr}% CTR.</p>}
          <p className="adv-sub">{invoice.note}</p>
          <button onClick={() => window.print()}>🖨 Print / save PDF</button>
          <button onClick={() => setInvoice(null)}>Close</button>
        </article>
      )}
    </div>
  );
}

export function AdsModeration() {
  const [ads, setAds] = useState([]);
  const [queue, setQueue] = useState([]);
  const [msg, setMsg] = useState('');
  const [reason, setReason] = useState({});
  const load = () => api('/api/admin/ads')
    .then((d) => { setAds(d.ads || []); setQueue(d.moderationQueue || []); })
    .catch((e) => setMsg(e.message));
  useEffect(() => { load(); }, []);
  const act = (ad, status) => api(`/api/admin/ads/${ad.id}`, {
    method: 'PATCH',
    body: { status, reason: reason[ad.id] || '', adminNote: reason[ad.id] || '',
      creditAmountGbp: ad.amountGbp },
  }).then(() => { setMsg(`${ad.title} → ${status}`); load(); }).catch((e) => setMsg(e.message));
  const row = (ad) => (
    <div key={ad.id} className="ad-mod-row">
      <span>
        <b>{ad.title}</b> {ad.business} · {ad.status}/{ad.paymentStatus} · {gbp(ad.amountGbp)}
        <small> 👁{ad.stats?.impressions ?? ad.impressionsServed ?? 0}
          {' '}🖱{ad.stats?.clicks ?? ad.clicks ?? 0} CTR {ad.stats?.ctr ?? 0}%
          {ad.creativeWarnings?.length ? ` · ⚠️ ${ad.creativeWarnings.join(' ')}` : ''}</small>
      </span>
      <input placeholder="Reason (reject / credit)" value={reason[ad.id] || ''}
        onChange={(e) => setReason({ ...reason, [ad.id]: e.target.value })} />
      {['active', 'paused', 'rejected', 'refund_flagged'].map((s) => (
        <button key={s} onClick={() => act(ad, s)}>{s}</button>
      ))}
    </div>
  );
  return (
    <section className="panel v109-panel ad-moderation">
      <h3>🛡️ Ad moderation queue ({queue.length} waiting)</h3>
      {msg && <p>{msg}</p>}
      {queue.length ? queue.map(row) : <p>No campaigns waiting for approval/payment review.</p>}
      <h4>All campaigns</h4>
      {ads.map(row)}
      {!ads.length && <p>No ad applications yet.</p>}
    </section>
  );
}
