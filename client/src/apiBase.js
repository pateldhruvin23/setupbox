// Normalise VITE_API_URL so small env mistakes don't break every fetch
// (v8.0.1): trailing slashes, a trailing /api (which would produce
// /api/api/...), surrounding whitespace/quotes, or a missing scheme.
export function normalizeApiBase(raw) {
  let value = String(raw || '').trim().replace(/^["']|["']$/g, '').trim();
  if (!value) return '';
  if (!/^https?:\/\//i.test(value) && !value.startsWith('/')) {
    value = `https://${value}`;
  }
  value = value.replace(/\/+$/, '');
  value = value.replace(/\/api$/i, '');
  return value.replace(/\/+$/, '');
}

export const NETWORK_ERROR_MESSAGE =
  "Couldn't reach the SetupBox server — it may be waking up or restarting. Wait a few seconds and tap Retry.";
