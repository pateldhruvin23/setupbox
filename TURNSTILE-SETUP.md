# Cloudflare Turnstile bot check (Telnexa v11.4.6)

Protects register, login, forgot-password and ad apply. The widget
appears only after BOTH values are set; enforcement happens only when
the backend secret is set (fail-closed then). Unset = previous behaviour.

1. Cloudflare dashboard → Turnstile → Add widget (free).
   - Hostnames: `setupbox-eight.vercel.app` (+ your domain later).
   - Widget mode: Managed (recommended).
2. Copy the Site Key (public) and Secret Key (secret).
3. Set:
   - Vercel env: `VITE_TURNSTILE_SITE_KEY` = site key, then redeploy.
   - Lightsail env (new deployment): `TURNSTILE_SECRET_KEY` = secret key.
4. Hard-refresh: the bot check shows on login/register/forgot/ad-apply.
   Google Sign-In does not need Turnstile (Google already verifies).

Never paste the secret key in chat or screenshots.
