import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, getToken } from './api.js';
import { useGlobalSettings } from './globalConfig.js';

/** v9 homepage ads / offers / announcements section (user main page). */
export function HomeOffers({ user }) {
  const settings = useGlobalSettings();
  const [offers, setOffers] = useState([]);
  const [openId, setOpenId] = useState('');
  useEffect(() => {
    let cancelled = false;
    api('/api/home/offers', getToken() ? {} : { token: '' })
      .then((d) => { if (!cancelled) setOffers(d.offers || []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [user?.id, user?.isPremium]); // eslint-disable-line
  // v11.3: identical duplicate offer cards shown once (data untouched).
  const seen = new Set();
  const shown = offers.filter((o) => {
    const k = `${o.kind}|${o.title}|${o.text || ''}`;
    if (seen.has(k)) return false; seen.add(k); return true;
  });
  if (settings.home?.offers === false || !shown.length) return null;
  return (
    <section className="home-offers" aria-label="Offers and announcements">
      <div className="section-head">
        <p className="eyebrow">For you</p>
        <h2>Offers &amp; announcements</h2>
      </div>
      <div className="offers-scroll">
        {shown.map((o) => {
          const open = openId === o.id;
          const long = (o.text || '').length > 130;
          return (
          <article key={o.id} className={`offer-card offer-card--${o.kind} ${open ? 'open' : ''}`}
            style={{ background: o.bg, color: o.fg }}>
            {o.mediaUrl && (o.mediaType === 'video'
              ? <video src={o.mediaUrl} autoPlay muted loop playsInline />
              : <img src={o.mediaUrl} alt="" loading="lazy"
                  onError={(e) => { e.currentTarget.remove(); }} />)}
            <span className="offer-kind">{o.kind}</span>
            <strong>{o.title}</strong>
            {o.text && <p className={open ? '' : 'clamp-3'}>{o.text}</p>}
            <div className="offer-actions">
              {long && <button type="button" className="btn btn-glass btn-sm" aria-expanded={open}
                onClick={() => setOpenId(open ? '' : o.id)}>{open ? 'Show less' : 'Read more'}</button>}
              {o.linkUrl && (
                o.linkUrl.startsWith('/')
                  ? <Link className="btn btn-primary btn-sm" to={o.linkUrl}>{o.ctaLabel || 'Open'}</Link>
                  : <a className="btn btn-primary btn-sm" href={o.linkUrl} target="_blank" rel="noreferrer">{o.ctaLabel || 'Open'}</a>
              )}
            </div>
          </article>);})}
      </div>
    </section>
  );
}

/** v9 Premium panel for Profile: plan, Stripe checkout, promo redeem. */
export function PremiumPanel({ user, setUser }) {
  const [params] = useSearchParams();
  const [data, setData] = useState(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [packages, setPackages] = useState([]);
  useEffect(() => { api('/api/premium/packages').then((d) => setPackages(d.packages || [])).catch(() => {}); }, []);

  const load = () => api('/api/premium/me').then(setData).catch(() => {});
  useEffect(() => {
    load();
    // Returning from Stripe checkout: verify + grant server-side.
    const sessionId = params.get('session_id');
    if (params.get('premium') === 'success' && sessionId) {
      setBusy('confirm');
      api('/api/premium/confirm', { method: 'POST', body: { sessionId } })
        .then((d) => {
          setNotice(d.message);
          setUser?.((u) => (u ? { ...u, premium: d.premium, isPremium: d.premium.active } : u));
          load();
        })
        .catch((e) => setError(e.message))
        .finally(() => setBusy(''));
    } else if (params.get('premium') === 'cancelled') {
      setNotice('Checkout cancelled — no payment was taken.');
    }
  }, []); // eslint-disable-line

  if (!data) return (
    <section className="panel premium-panel" aria-busy="true" aria-label="Loading Premium">
      <span className="skeleton skeleton-line w35" /><span className="skeleton skeleton-line w80" />
      <div className="premium-benefits"><span className="skeleton skeleton-card" /><span className="skeleton skeleton-card" /><span className="skeleton skeleton-card" /></div>
    </section>
  );
  const { premium, plan } = data;
  const adFree = data.adFree || user?.adFree || { active: false };
  const checkout = async () => {
    setBusy('checkout'); setError('');
    try {
      const d = await api('/api/premium/checkout', { method: 'POST', body: {} });
      window.location.href = d.url;
    } catch (e) { setError(e.message); setBusy(''); }
  };
  const redeem = async (e) => {
    e.preventDefault();
    setBusy('redeem'); setError(''); setNotice('');
    try {
      const d = await api('/api/premium/redeem', { method: 'POST', body: { code } });
      setNotice(d.message); setCode('');
      setUser?.((u) => (u ? { ...u, premium: d.premium, isPremium: d.premium.active, adFree: d.adFree || u.adFree, isAdFree: !!d.adFree?.active, adFreeUntil: d.adFree?.until || u.adFreeUntil } : u));
      load();
    } catch (err) { setError(err.message); } finally { setBusy(''); }
  };

  return (
    <section className="panel premium-panel" aria-label="Premium">
      <h2>
        Premium{' '}
        {premium.active
          ? <span className="verified-badge">Active · {premium.daysLeft} days left</span>
          : <span className="viewonly-badge">Free plan</span>}
      </h2>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice banner" role="status">{notice}</p>}
      <p className="muted">
        {premium.active
          ? `Your Premium runs until ${new Date(premium.until).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}. Higher channel/show limits, premium-only channels and a Premium badge are on.`
          : `Premium (${plan.priceLabel}) gives you ${plan.limitMultiplier}x channel/show limits, premium-only channels and a Premium badge.`}
      </p>
      {packages.length > 0 && (
        <div className="premium-packages" aria-label="Premium packages">
          {packages.map((p) => (
            <article key={p.id} className={`package-card${p.recommended ? ' is-recommended' : ''}`}>
              <strong>{p.name}{p.recommended ? ' ⭐ Recommended' : ''}</strong>
              <span className="package-price">{p.currency} {Number(p.price).toFixed(2)} <small>/ {p.durationDays} days</small></span>
              <ul>
                <li>{p.allowances?.adFree ? '🚫 Ad-free' : 'Ads included'}</li>
                <li>{p.allowances?.backgroundPlay ? '🎧 Background play' : 'No background play'}</li>
                <li>📱 {p.allowances?.devices} devices</li>
                <li>📺 {p.allowances?.channelAccess}</li>
                <li>⬇ Downloads: {p.allowances?.downloadLimit} · ⬆ Uploads: {p.allowances?.uploadLimit}</li>
                {p.allowances?.discountPct > 0 && <li>🏷 {p.allowances.discountPct}% discount allowance</li>}
              </ul>
            </article>
          ))}
        </div>
      )}
      <div className="premium-benefits" aria-label="Premium benefits">
        <span>{plan.limitMultiplier}x limits<small>More channels &amp; shows</small></span>
        <span>Premium channels<small>Unlock premium-only line-ups</small></span>
        <span>Premium badge<small>Shown on your profile</small></span>
      </div>
      <div className={`adfree-status ${adFree.active ? 'is-on' : ''}`} role="status">
        <strong>{adFree.active ? '🚫 Ads OFF' : 'Ads on'}</strong>
        <span>{adFree.active
          ? `Ad-free until ${new Date(adFree.until).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })} (${adFree.daysLeft} day${adFree.daysLeft === 1 ? '' : 's'} left). This is ad-free only — Premium features like background play and premium channels are not included.`
          : 'Have an ad-free code like ADFREE3? Redeem it below for 3 days with no ads — no Premium needed.'}</span>
      </div>
      {data.pendingDiscount && (
        <p className="notice banner">
          {data.pendingDiscount.percentOff}% off saved (code {data.pendingDiscount.code}) — applied at checkout.
        </p>
      )}
      {plan.enabled && (
        <div className="row">
          <button type="button" className="btn btn-primary" disabled={busy === 'checkout'}
            onClick={checkout}>
            {busy === 'checkout' ? 'Opening checkout…'
              : premium.active ? 'Extend Premium' : `Get Premium — ${plan.priceLabel}`}
          </button>
          {!data.stripeConfigured && (
            <span className="muted small">
              Online payment is not set up yet (admin: add Stripe price in Lightsail).
              Promo codes below still work.
            </span>
          )}
        </div>
      )}
      <form className="form" onSubmit={redeem}>
        <label>Promo code
          <input value={code} placeholder="e.g. ADFREE3" autoComplete="off"
            onChange={(e) => setCode(e.target.value.toUpperCase())} />
        </label>
        <button className="btn btn-glass" disabled={busy === 'redeem' || !code.trim()}>
          {busy === 'redeem' ? 'Redeeming…' : 'Redeem code'}
        </button>
      </form>
      {data.invoices.length > 0 && (
        <>
          <h3>Billing history</h3>
          <ul className="premium-invoices">
            {data.invoices.map((i) => (
              <li key={i.id}>
                <span>{i.plan} · {i.days} days · {i.source}</span>
                <span>{i.amountLabel} · {new Date(i.createdAt).toLocaleDateString('en-GB')}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
