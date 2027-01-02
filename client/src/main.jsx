import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import ErrorBoundary from './ErrorBoundary.jsx';
import { API_BASE } from './api.js';
import { startR2ViewCounter } from './r2Views.js';
import './styles.css';
import './ui-v106.css';
import './ui-v107.css';
import './v109.css';
import './v1010.css';
import './ui-v11.css';
import './ui-v1102.css'; // v11.0.2 UI-perfect audit fix
import './v111.css'; // v11.1.0 advance UX
import './v112.css'; // v11.2.0 fixes + responsive
import './v1121.css'; // v11.2.1 pixel polish
import './v113.css'; // v11.3.0 organised UI
import './v1131.css'; // v11.3.1 bell panel + background play
import './v1132.css'; // v11.3.2 series daily flow
import './v114.css'; // v11.4.0 legal/security
import './v1141.css'; // v11.4.1 R2 free-tier guard
import './v1142.css'; // v11.4.2 ad-free promo
import './v1143.css'; // v11.4.3 live score/onboarding/ads/KB
import './v1144.css';
import './v1145.css'; // v11.4.5 performance
import './v1146.css'; // v11.4.6 backend security
import './v1147.css'; // v11.4.7 in-app confirm/prompt dialog
import './v1149.css'; // v11.4.9 YouTube ads + image audio + PIN eye/keypad
import './v1147-glass.css'; // v11.4.7 premium glass design (scoped, rollback-able) — last
import { ConfirmDialogHost } from './confirmDialog.jsx';

// Warm-up ping (v5.2): fire-and-forget so the free-tier backend starts
// waking the moment the site opens. No UI effect, errors ignored.
try { document.documentElement.dataset.design =
  localStorage.getItem('telnexa_design') === 'classic' ? 'classic' : 'glass'; } catch { /* ignore */ }
startR2ViewCounter(); // v11.4.1 batched browser Class B estimate
try { fetch(`${API_BASE}/api/ping`, { cache: 'no-store' }).catch(() => {}); } catch { /* ignore */ }

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <App />
        <ConfirmDialogHost />
      </BrowserRouter>
    </ErrorBoundary>
  </React.StrictMode>,
);

// PWA: register the service worker in production builds only, so local
// dev never serves stale assets.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      reg.update().catch(() => {});
      // New SW takes over (skipWaiting + clients.claim in sw.js):
      // reload once so stale JS/CSS can never blank the screen.
      let reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloading) return;
        try {
          if (sessionStorage.getItem('stb_sw_reloaded') === '11.4.9') return;
          sessionStorage.setItem('stb_sw_reloaded', '11.4.9');
        } catch { /* ignore */ }
        reloading = true;
        window.location.reload();
      });
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'installed' && navigator.serviceWorker.controller) {
            worker.postMessage({ type: 'SKIP_WAITING' });
          }
        });
      });
    } catch { /* SW is an enhancement; app works without it */ }
  });
}
