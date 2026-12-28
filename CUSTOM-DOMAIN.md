# Telnexa v11 — custom domain + hosting guide

No domain is hardcoded in the app. Everything below is environment
variables + DNS, so the same build works on the Vercel/Lightsail URLs
today and on your own domain tomorrow. Replace `YOUR-DOMAIN` with the
real domain (example shape: `telnexa.example` — use the one you buy).

## Architecture (current, keep it)

| Piece | Host | Address today |
|---|---|---|
| Frontend (React/Vite PWA) | Vercel | `setupbox-eight.vercel.app` |
| Backend (Express + Socket.IO) | AWS Lightsail Containers, London | `setupbox-server.yfjtr8xpwn01j.eu-west-2.cs.amazonlightsail.com` |
| Database | Aiven Free PostgreSQL | via `DATABASE_URL` |

Recommended final shape: `https://YOUR-DOMAIN` (+ `www`) → Vercel
frontend, and `https://api.YOUR-DOMAIN` → Lightsail backend. Keeping the
API on its own subdomain means cookies/CORS stay clean and you can move
either side later without touching the other.

## 1. Frontend domain (Vercel)

1. Vercel → your project → **Settings → Domains → Add** `YOUR-DOMAIN`,
   then add `www.YOUR-DOMAIN` (set one to redirect to the other).
2. At your registrar/DNS host add exactly the records Vercel shows
   (usually an `A` record for the root and a `CNAME` for `www`).
   Copy Vercel's values — do not invent them.
3. Wait for Vercel to show **Valid Configuration** + HTTPS issued.
4. Vercel → **Settings → Environment Variables** (Production + Preview):
   - `VITE_API_URL` = `https://api.YOUR-DOMAIN` (or keep the Lightsail
     URL until step 2 is done). No trailing `/api`. This is a public
     build-time value, not a secret.
5. **Redeploy** the frontend (env changes need a new build).

## 2. Backend domain (Lightsail)

1. Lightsail → your container service → **Custom domains** → create a
   certificate for `api.YOUR-DOMAIN` and attach it to the service.
2. Lightsail shows a DNS validation record — add it at your DNS host,
   wait for **Valid**, then add the `CNAME` Lightsail shows for
   `api.YOUR-DOMAIN` pointing at the Lightsail service domain.
3. Create a **new deployment** with these environment variables
   (keep all existing ones — `DATABASE_URL`, `JWT_SECRET`, Brevo,
   Stripe, Groq/Gemini, VAPID, `ADMIN_EMAILS`, …):
   - `CLIENT_ORIGIN` = `https://YOUR-DOMAIN,https://www.YOUR-DOMAIN`
     (comma-separated; www/non-www twins are also auto-allowed)
   - `APP_URL` = `https://YOUR-DOMAIN` (emailed verify/reset links)
   - `PUBLIC_API_URL` = `https://api.YOUR-DOMAIN` (share-page OG images,
     Stripe webhook URLs shown in Admin)
4. After it is healthy, check `https://api.YOUR-DOMAIN/api/health`
   shows `"version":"11.0.0"`, then set Vercel `VITE_API_URL` to
   `https://api.YOUR-DOMAIN` and redeploy the frontend.

Order matters: backend first (step 2.3), frontend second — otherwise the
new domain loads but every API call is CORS-blocked.

## 3. SEO files (one find-and-replace)

- `client/public/robots.txt` and `client/public/sitemap.xml` contain
  `YOUR-DOMAIN` placeholders (sitemaps must be absolute). Replace with
  the real domain, commit, push — Vercel redeploys automatically.
- Page title/description/Open Graph/Twitter/PWA manifest are already
  domain-free (relative URLs), so share previews work on any domain.
- Optional: submit `https://YOUR-DOMAIN/sitemap.xml` in Google Search
  Console once DNS + HTTPS are live.

## 4. Services to update after the domain is live

- **Stripe**: Admin → Premium & billing shows the webhook URLs from
  `PUBLIC_API_URL` (`/api/premium/webhook`, `/api/ads/webhook`) — add
  those exact URLs in Stripe → Developers → Webhooks, and set
  `STRIPE_SECRET_KEY` (`sk_…`), `STRIPE_PRICE_ID` (`price_…`) and
  `STRIPE_WEBHOOK_SECRET` (`whsec_…`) on Lightsail. Never paste secret
  values in chat or screenshots.
- **Brevo email**: verify your domain in Brevo (SPF/DKIM DNS records
  Brevo shows you) so `EMAIL_FROM` can be e.g. `Telnexa <hello@YOUR-DOMAIN>`.
  `BREVO_API_KEY` must be the API key starting `xkeysib-`, not the SMTP
  key starting `xsmtpsib-`.
- **Groq/Gemini AI**: keys stay server-side on Lightsail
  (`GROQ_API_KEY` / `GEMINI_API_KEY`); no domain change needed. Without
  a key the built-in Telnexa AI engine still works.
- **Push (VAPID)**: subscriptions are per-origin — users re-enable
  notifications once on the new domain (Profile → Notifications,
  installed home-screen app on iPhone).

## 5. Verify (2 minutes)

1. `https://YOUR-DOMAIN` loads, login works, guide shows channels.
2. `https://api.YOUR-DOMAIN/api/health` → version `11.0.0`, db ok.
3. Open a share link `/c/CODE` in a private window — preview + OG image.
4. Register a test account — verification email link points at
   `https://YOUR-DOMAIN`, not the old Vercel URL.
5. Keep the old Vercel/Lightsail URLs working until all of the above
   pass; they cost nothing and are your rollback.

## Deploying v11 itself (before any domain change)

Frontend auto-deploys on push to GitHub (`pateldhruvin23/setupbox`).
Backend does **not** auto-pull: after the GitHub Actions image build is
green, create a **new Lightsail deployment** (same env vars) and check
`/api/health` reports `11.0.0`. No manual SQL, no new required env vars.
