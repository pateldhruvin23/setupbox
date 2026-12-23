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

export async function api(path, options = {}) {
  const token = options.token ?? activeToken();
  const { token: _omit, ...rest } = options;
  const method = String(options.method || 'GET').toUpperCase();
  // Safe (read-only) requests retry through a Render cold start /
  // restart instead of surfacing the browser's raw "Failed to fetch".
  const attempts = method === 'GET' || method === 'HEAD' ? 3 : 1;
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
        await sleep(1500 * (attempt + 1));
      }
    }
  }
  if (lastNetworkError) {
    const err = new Error(NETWORK_ERROR_MESSAGE);
    err.code = 'network';
    err.cause = lastNetworkError;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || data.message || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code || '';
    err.data = data;
    throw err;
  }
  return data;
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
    socket = io(API_BASE || '/', { auth: { token } });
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
