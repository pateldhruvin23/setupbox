import { io } from 'socket.io-client';

// Local dev: empty, Vite proxies /api + sockets to Express on :4000.
// Production (Vercel): set VITE_API_URL to your backend URL,
// e.g. https://setupbox-api.onrender.com  (no trailing slash)
export const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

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

export async function api(path, options = {}) {
  const token = options.token ?? activeToken();
  const { token: _omit, ...rest } = options;
  const res = await fetch(`${API_BASE}${path}`, {
    ...rest,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Device-Id': getDeviceId(),
      ...(options.headers || {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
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
