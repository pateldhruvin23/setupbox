import React from 'react';

/* v10.11.2: a render crash must never leave a blank dark screen.
   Show a clear message with Reload, Clear cache & reload, and Home. */
export async function clearAppCacheAndReload() {
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch { /* ignore */ }
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
  } catch { /* ignore */ }
  try { sessionStorage.setItem('stb_cache_cleared', String(Date.now())); } catch { /* ignore */ }
  window.location.reload();
}

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // Keep a breadcrumb for support; never show a stack to viewers.
    try { console.error('[Telnexa] render error', error, info?.componentStack); } catch { /* ignore */ }
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="page narrow center page-in" role="alert" style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: 24 }}>
        <section className="card maintenance-card" style={{ maxWidth: 560, textAlign: 'center' }}>
          <img src="/telnexa-icon.png" alt="" width="64" height="64" style={{ borderRadius: 16, margin: '0 auto 14px', display: 'block' }} />
          <h1>Telnexa hit a problem</h1>
          <p className="muted">This screen could not load. Your account and channels are safe — reload, or clear the app cache if an old version is stuck.</p>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap', marginTop: 18 }}>
            <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>Reload</button>
            <button type="button" className="btn btn-glass" onClick={clearAppCacheAndReload}>Clear cache &amp; reload</button>
            <a className="btn btn-glass" href="/">Home</a>
          </div>
        </section>
      </main>
    );
  }
}
