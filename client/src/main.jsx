import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { API_BASE } from './api.js';
import './styles.css';
import './ui-v106.css';
import './ui-v107.css';
import './v109.css';
import './v1010.css';

// Warm-up ping (v5.2): fire-and-forget so the free-tier backend starts
// waking the moment the site opens. No UI effect, errors ignored.
try { fetch(`${API_BASE}/api/ping`, { cache: 'no-store' }).catch(() => {}); } catch { /* ignore */ }

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
);

// PWA: register the service worker in production builds only, so local
// dev never serves stale assets.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
