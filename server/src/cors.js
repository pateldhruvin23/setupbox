'use strict';
/* Robust CORS origin checking (v8.0.1).
   Root cause of admin "Failed to fetch": CLIENT_ORIGIN listed only
   https://setupbox-eight.vercel.app, so opening admin from the www
   variant or a Vercel preview deployment got NO
   Access-Control-Allow-Origin header and the browser blocked every
   API call. This checker also allows www/non-www twins of configured
   origins and this project's Vercel preview deployments, while still
   rejecting unrelated sites. Auth/permissions are unchanged. */

const normalizeOrigin = (value) => {
  if (!value) return '';
  try {
    const u = new URL(String(value).trim());
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch {
    return String(value).trim().replace(/\/+$/, '').toLowerCase();
  }
};

function configuredOrigins(env = process.env) {
  const raw = [env.CLIENT_ORIGIN, env.APP_URL].filter(Boolean).join(',');
  const set = new Set();
  for (const part of raw.split(',')) {
    const origin = normalizeOrigin(part);
    if (!origin) continue;
    set.add(origin);
    // www / non-www twin
    try {
      const u = new URL(origin);
      const twinHost = u.hostname.startsWith('www.')
        ? u.hostname.slice(4)
        : `www.${u.hostname}`;
      set.add(`${u.protocol}//${twinHost}${u.port ? `:${u.port}` : ''}`);
    } catch { /* ignore */ }
  }
  return set;
}

// This project's Vercel deployments: production setupbox-eight.vercel.app
// and previews setupbox-eight-<hash>-<team>.vercel.app.
const PROJECT_VERCEL_RE = /^https:\/\/setupbox-eight(?:-[a-z0-9-]+)?\.vercel\.app$/;
// v10.3 AWS Amplify Hosting: https://<branch>.<app-id>.amplifyapp.com
// (and the app root https://<app-id>.amplifyapp.com). Scoped to the
// amplifyapp.com suffix only — lookalikes such as evilamplifyapp.com or
// amplifyapp.com.evil.example do not match. Set CLIENT_ORIGIN to your
// exact Amplify/custom domain too; this covers branch previews.
const AMPLIFY_RE = /^https:\/\/[a-z0-9][a-z0-9-]*(?:\.[a-z0-9]+)?\.amplifyapp\.com$/;
const LOCAL_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function makeOriginChecker(env = process.env) {
  const allowed = configuredOrigins(env);
  const allowAll = allowed.size === 0; // local/dev default, as before
  return function isOriginAllowed(origin) {
    if (!origin) return true; // curl / same-origin / server-to-server
    if (allowAll) return true;
    const normalized = normalizeOrigin(origin);
    if (allowed.has(normalized)) return true;
    if (LOCAL_RE.test(normalized)) return true;
    if (PROJECT_VERCEL_RE.test(normalized)) return true;
    if (AMPLIFY_RE.test(normalized)) return true;
    return false;
  };
}

const CORS_OPTIONS = {
  methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type', 'X-Device-Id'],
  maxAge: 86400,
};

module.exports = { normalizeOrigin, configuredOrigins, makeOriginChecker, CORS_OPTIONS, AMPLIFY_RE, PROJECT_VERCEL_RE };
