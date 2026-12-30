# Google Sign-In setup (Telnexa v11.4.6)

The button appears on Login/Register only after BOTH values are set.
Until then the site works exactly as before (email + password).

1. Google Cloud Console → create/select a project (free).
2. APIs & Services → OAuth consent screen → External → app name
   "Telnexa", your support email, save. (Publish when ready; testing
   mode works for your own Google account first.)
3. Credentials → Create credentials → OAuth client ID → Web application.
   - Authorised JavaScript origins:
     - `https://setupbox-eight.vercel.app`
     - your future domain, e.g. `https://telnexa.co.uk` (add later)
     - `http://localhost:5173` (only if you test locally)
   - No redirect URI is needed (button uses an ID token).
4. Copy the Client ID (`....apps.googleusercontent.com`). It is public
   by design — it is NOT a secret. Never share the client SECRET; this
   integration does not need it.
5. Set it in two places, same value:
   - Vercel → Project → Settings → Environment Variables:
     `VITE_GOOGLE_CLIENT_ID` = the client ID (Production), then redeploy.
   - Lightsail → `setupbox-server` → new deployment → environment:
     `GOOGLE_CLIENT_ID` = the client ID.
6. Hard-refresh the site: "Continue with Google" appears. The server
   verifies the token (audience, issuer, expiry, verified email) before
   creating/linking the account; role is never taken from Google.
   Admin 2FA, if enabled, is still asked after Google sign-in.
