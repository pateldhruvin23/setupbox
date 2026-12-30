/* v11.4.1 R2 free-tier guard: browser Class B estimate.
 * Images served from the R2 public host are Class B (read) ops the
 * server cannot see. Count <img> loads from R2-looking hosts/paths in
 * memory and beacon ONE batched count per minute (and on tab hide) to
 * /api/media/r2-views, which aggregates server-side in memory too —
 * no request or DB write per image. Cached images that never reach
 * R2 may still count here, so this is an estimate (labelled as such
 * in Admin). Custom-domain R2 images under the setupbox/ prefix are
 * matched by path. */
import { API_BASE } from './api.js';

let count = 0;
let started = false;

const looksLikeR2 = (src) => {
  try {
    const u = new URL(src, window.location.href);
    return /(^|\.)r2\.dev$/i.test(u.hostname)
      || /r2\.cloudflarestorage\.com$/i.test(u.hostname)
      || u.pathname.includes('/setupbox/');
  } catch { return false; }
};

function flush() {
  if (!count) return;
  const n = Math.min(count, 500);
  count = 0;
  try {
    fetch(`${API_BASE}/api/media/r2-views`, {
      method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ count: n }),
    }).catch(() => {});
  } catch { /* estimate only — never break the page */ }
}

export function startR2ViewCounter() {
  if (started || typeof document === 'undefined') return;
  started = true;
  document.addEventListener('load', (e) => {
    const el = e.target;
    if (el && el.tagName === 'IMG' && el.currentSrc && looksLikeR2(el.currentSrc)) {
      count += 1;
    }
  }, true);
  window.setInterval(flush, 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
}
