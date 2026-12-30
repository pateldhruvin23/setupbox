import { io } from 'socket.io-client';
import { normalizeApiBase, NETWORK_ERROR_MESSAGE } from './apiBase.js';

// Local dev: empty, Vite proxies /api + sockets to Express on :4000.
// Production (Vercel): set VITE_API_URL to your backend URL,
// e.g. https://setupbox-2xzt.onrender.com (trailing slash / /api ok)
export const API_BASE = normalizeApiBase(import.meta.env.VITE_API_URL || '');

export const getToken = () => localStorage.getItem('stb_token') || '';
export const setToken = (t) => (t ? localStorage.setItem('stb_token', t) : localStorage.removeItem('stb_token'));
export const getGuestToken = () => localStorage.getItem('stb_guest_token') || '';
export const setGuestToken = (t) => (t ? localStorage.setItem('stb_guest_token', t) : localStorage.removeItem('stb_guest_token'));

/** User token wins; otherwise fall back to a guest-remote token. */
export const activeToken = () => getToken() || getGuestToken();

export const getDeviceId = () => {
  let id = localStorage.getItem('stb_device_id');
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : `dev-${Date.now()}-${Math.random()}`);
    localStorage.setItem('stb_device_id', id);
  }
  return id;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* v10 wake-up: Render free sleeps after ~15 idle minutes. Ping early
   and often (load, tab return) so the cold start overlaps rendering.
   Throttled so it never spams. */
let lastWarmAt = 0;
export function warmUpServer() {
  const now = Date.now();
  // v11.4.5: Lightsail does not sleep like Render free did — pinging
  // every 30s just adds load. Once per 5 minutes is plenty.
  if (now - lastWarmAt < 5 * 60000) return;
  lastWarmAt = now;
  try {
    fetch(`${API_BASE}/api/ping`, { cache: 'no-store', keepalive: true }).catch(() => {});
  } catch { /* ignore */ }
}

/* Cached shell data: last good guide/channels/store/config, shown
   instantly while the server wakes instead of a blank failure. */
const CACHEABLE = ['/api/epg', '/api/channels', '/api/store', '/api/public/config'];
// v11.4.5: keep the query in the key — /api/epg?dayOffset=1 must not
// overwrite today's cached guide.
const cacheKey = (path) => `stb_cache_${path}`;
function readCache(path) {
  try {
    const raw = localStorage.getItem(cacheKey(path));
    if (!raw) return null;
    const { at, data } = JSON.parse(raw);
    if (Date.now() - at > 24 * 3600 * 1000) return null;
    return { ...data, _cached: true, _cachedAt: at };
  } catch { return null; }
}
function writeCache(path, data) {
  try {
    const text = JSON.stringify({ at: Date.now(), data });
    if (text.length < 400000) localStorage.setItem(cacheKey(path), text);
  } catch { /* storage full — cache is best-effort */ }
}

async function apiFetch(path, options = {}) {
  const token = options.token ?? activeToken();
  const { token: _omit, ...rest } = options;
  const method = String(options.method || 'GET').toUpperCase();
  // Safe (read-only) requests retry through a Render cold start /
  // restart instead of surfacing the browser's raw "Failed to fetch".
  const attempts = method === 'GET' || method === 'HEAD' ? 4 : 1;
  let res;
  let lastNetworkError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      res = await fetch(`${API_BASE}${path}`, {
        ...rest,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'X-Device-Id': getDeviceId(),
          ...(options.headers || {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
      lastNetworkError = null;
      break;
    } catch (e) {
      lastNetworkError = e;
      if (attempt < attempts - 1) {
        // Wake the backend, then back off before retrying.
        fetch(`${API_BASE}/api/ping`, { cache: 'no-store' }).catch(() => {});
        // eslint-disable-next-line no-await-in-loop
        await sleep([1000, 2500, 5000][attempt] || 5000);
      }
    }
  }
  if (lastNetworkError) {
    if (method === 'GET' && CACHEABLE.some((c) => path.startsWith(c))) {
      const cached = readCache(path);
      if (cached) { warmUpServer(); return cached; }
    }
    const err = new Error(NETWORK_ERROR_MESSAGE);
    err.code = 'network';
    err.cause = lastNetworkError;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok && method === 'GET' && CACHEABLE.some((c) => path.startsWith(c))) {
    writeCache(path, data);
  }
  if (!res.ok) {
    // v10.2: database quota/unreachable — tell the app shell to show the
    // maintenance screen instead of scattered failures.
    if (data.code === 'db_quota' || data.code === 'db_unavailable') {
      try {
        window.dispatchEvent(new CustomEvent('stb-db-degraded', { detail: data }));
      } catch { /* ignore */ }
    }
    const err = new Error(data.error || data.message || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code || '';
    err.data = data;
    throw err;
  }
  return data;
}

/* v11.4.5: in-flight GET dedupe + stale-while-revalidate.
 * Home/guide/mobile-TV often ask for /api/epg at the same moment —
 * they now share ONE network request. Callers that pass
 * { swr: true, onUpdate } get the last cached payload instantly and
 * the fresh payload via onUpdate when it lands (cache updated too).
 * Without swr, behaviour is unchanged apart from dedupe. */
const inFlightGets = new Map();
export function api(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  if (method !== 'GET') return apiFetch(path, options);
  const token = options.token ?? activeToken();
  const dedupeKey = `${token}:${path}`;
  const shared = () => {
    if (!inFlightGets.has(dedupeKey)) {
      const promise = apiFetch(path, options)
        .finally(() => { inFlightGets.delete(dedupeKey); });
      inFlightGets.set(dedupeKey, promise);
    }
    return inFlightGets.get(dedupeKey);
  };
  if (options.swr && CACHEABLE.some((c) => path.startsWith(c))) {
    const cached = readCache(path);
    if (cached) {
      shared()
        .then((fresh) => { try { options.onUpdate?.(fresh); } catch { /* ignore */ } })
        .catch(() => { /* keep showing cached; next poll retries */ });
      return Promise.resolve(cached);
    }
  }
  return shared();
}

/** One shared socket. If the active token changes (login, logout,
    guest claim/exit) the old socket is dropped and recreated so the
    server always sees the right identity. */
let socket;
let socketToken = null;
export function getSocket() {
  const token = activeToken();
  if (socket && socketToken !== token) {
    socket.disconnect();
    socket = null;
  }
  if (!socket) {
    socket = io(API_BASE || '/', {
      auth: { token },
      reconnection: true, reconnectionAttempts: Infinity,
      reconnectionDelay: 800, reconnectionDelayMax: 8000, timeout: 20000,
    });
    // On reconnect, tell screens to resync state from the server.
    socket.on('connect', () => {
      try { window.dispatchEvent(new CustomEvent('stb-socket-reconnected')); } catch { /* ignore */ }
    });
    socketToken = token;
  }
  if (!socket.connected) socket.connect();
  return socket;
}

export function resetSocket() {
  if (socket) socket.disconnect();
  socket = null;
  socketToken = null;
  return getSocket();
}
