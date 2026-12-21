import { io } from 'socket.io-client';

// Local dev: empty, Vite proxies /api + sockets to Express on :4000.
// Production (Vercel): set VITE_API_URL to your backend URL,
// e.g. https://setupbox-api.onrender.com  (no trailing slash)
export const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

export const getToken = () => localStorage.getItem('stb_token') || '';
export const setToken = (t) => (t ? localStorage.setItem('stb_token', t) : localStorage.removeItem('stb_token'));

export async function api(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
      ...(options.headers || {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

/** One shared socket; reconnects with the current login token. */
let socket;
export function getSocket() {
  if (!socket) socket = io(API_BASE || '/', { auth: { token: getToken() } });
  socket.auth = { token: getToken() };
  if (!socket.connected) socket.connect();
  return socket;
}
