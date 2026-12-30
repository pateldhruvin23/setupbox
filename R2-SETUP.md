# Telnexa image storage on Cloudflare R2 (free, images only) — v11.4.1

Telnexa stores **images only** in R2: channel logos, banners, avatars,
posters, offer/ad images and staff images. **Videos never go to R2** —
they stay as YouTube embeds or direct links (small overlay/ad clips keep
using the existing database upload). The database then stores only the
image URL, which keeps the free database small and fast.

R2 is **optional**. Until you finish this guide, images keep working
from the database exactly as before (fallback). Nothing breaks if you
skip it or do it later.

**Cost:** R2 free tier includes **10 GB storage/month**, 1M write
(Class A) and 10M read (Class B) operations/month, with **no egress
fees**. Telnexa images are compressed in the browser (target <300 KB)
and capped server-side, so 10 GB holds roughly 30,000+ images.
Cloudflare **may ask for a payment card** to activate R2 even on the
free tier — usage inside the free limits costs $0, but set a billing
alert in Cloudflare so there are no surprises.

---

## Step 1 — Create the bucket

1. Sign up / log in at <https://dash.cloudflare.com> (free account).
2. Left menu → **R2 Object Storage**. Accept the terms / activate R2
   (this is where a card may be requested).
3. **Create bucket** → name it exactly: `telnexa-images`
   → Location: Automatic (or Western Europe) → **Create bucket**.

## Step 2 — Make images publicly readable (pick ONE)

Images must be viewable by visitors' browsers. Two options:

**Option A — r2.dev subdomain (quickest, fine to start)**
1. Open the `telnexa-images` bucket → **Settings** tab.
2. Under **Public access / R2.dev subdomain** → **Allow access** →
   type `allow` to confirm.
3. Copy the URL shown, like `https://pub-xxxxxxxx.r2.dev`.
   This becomes `MEDIA_S3_PUBLIC_BASE_URL` below.
   (Cloudflare rate-limits r2.dev and it is not for heavy production
   traffic — move to Option B when you have your custom domain.)

**Option B — Custom domain (recommended once your domain is live)**
1. Your domain must be a zone in the same Cloudflare account.
2. Bucket → **Settings** → **Custom Domains** → **Connect Domain** →
   e.g. `images.YOUR-DOMAIN` → Connect. Cloudflare creates the DNS
   record and certificate automatically.
3. `MEDIA_S3_PUBLIC_BASE_URL` = `https://images.YOUR-DOMAIN`.

Do **not** make the bucket public any other way, and never share the
API token from the next step.

## Step 3 — Create an API token (Object Read & Write)

1. R2 overview page → **Manage R2 API Tokens** (top right) →
   **Create API token**.
2. Name: `telnexa-images-upload`.
3. Permissions: **Object Read & Write**.
4. Specify bucket: **Apply to specific buckets only** →
   `telnexa-images`. (Least privilege — the token cannot touch
   anything else in your Cloudflare account.)
5. TTL: Forever (or set a reminder to rotate it).
6. **Create API token.** Cloudflare shows, ONCE:
   - **Access Key ID**
   - **Secret Access Key**
   - **Endpoint** like `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`
   Copy all three into a safe place. **Never paste them in chat,
   GitHub, or screenshots.** If you lose the secret, delete the token
   and create a new one.

## Step 4 — Set the env vars on Lightsail (backend)

These are the exact names Telnexa already reads (`MEDIA_S3_*` — the
same names work for AWS S3, which is why they are not called `R2_*`):

| Env var | Value |
|---|---|
| `MEDIA_S3_BUCKET` | `telnexa-images` |
| `MEDIA_S3_REGION` | `auto` |
| `MEDIA_S3_ACCESS_KEY_ID` | Access Key ID from Step 3 |
| `MEDIA_S3_SECRET_ACCESS_KEY` | Secret Access Key from Step 3 |
| `MEDIA_S3_ENDPOINT` | `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` |
| `MEDIA_S3_PUBLIC_BASE_URL` | `https://pub-xxxxxxxx.r2.dev` (Option A) or `https://images.YOUR-DOMAIN` (Option B) — no trailing slash |
| `MEDIA_S3_PREFIX` | `setupbox/` (default; keep it) |
| `MEDIA_IMAGE_MAX_KB` | optional, default `2048` (per-image cap) |

Where: AWS Lightsail → Containers → your `setupbox-server` service →
**Deployments** → **Create new deployment** → add/edit the environment
variables there (Lightsail does not auto-pull `:latest`, and env
changes only apply on a new deployment) → **Save and deploy**.
Wait until the deployment is **Active**, then hard-refresh Telnexa.

> The frontend (Vercel) needs **no** R2 variables. Never put the
> secret key in Vercel or any `VITE_*` variable — those are public.

## Step 5 — Verify inside Telnexa

1. Log in as super admin → **Admin → System health**.
2. **Security & R2 image storage** card should show R2 **OK** with
   bucket `telnexa-images`.
3. Click **Test R2 upload (tiny image)**. You get a public URL —
   open it; a 1×1 image should load. If it errors, the message says
   why (usually wrong endpoint/keys, or public access not enabled).
4. Upload a new channel logo in Studio — it should now save as an
   `https://…r2.dev/…` (or your images domain) URL.

## Step 6 — Move existing database images (one click)

Admin → System health → **Move existing DB images to R2**.

- Moves existing logo/banner/avatar/poster/offer/staff **images** out
  of the database and replaces each field with its R2 URL.
- **Images only:** video/document uploads are skipped and untouched.
- **Idempotent:** running it again moves 0 (already-moved fields are
  URLs; object keys are content hashes).
- **Interrupt-safe:** each record is saved right after its images
  upload, so stopping midway loses nothing; just run it again.
- The result message reports how many images/KB moved, any failures
  (kept safely in the database), and whether more remain (batch cap
  1,000 images per run — run again to continue).
- Tiny generated SVG logos (<2 KB) stay inline on purpose.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Card still says "Not configured" | Env vars missing on the **active** Lightsail deployment, or deployment not finished. Check the three required names are spelled exactly. |
| Test upload HTTP 403 | Token lacks Object Read & Write on `telnexa-images`, or Access Key/Secret swapped. |
| Test upload network error | `MEDIA_S3_ENDPOINT` wrong — it must be `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` with **your** account ID, no bucket name at the end. |
| Upload OK but image URL 401/404 in browser | Public access not enabled (Step 2), or `MEDIA_S3_PUBLIC_BASE_URL` doesn't match the r2.dev/custom domain. |
| Logo saves but looks broken on site | Same as above — fix public base URL, then re-upload the logo or re-run the move. |

## Security notes

- The token can only read/write objects in `telnexa-images`. Rotate it
  if it is ever exposed: create a new token, update Lightsail env,
  redeploy, delete the old token.
- Anyone with an image URL can view that image (that is how logos
  work) — never upload private documents as "images".
- Deleting an image in Telnexa removes the database reference; the
  object may remain in the bucket until you delete it in Cloudflare.
  Orphaned images are tiny; check bucket size occasionally against
  the 10 GB free limit.

## Free-tier guard — notified before the free tier ends (v11.4.1)

Admin → **System health** → **R2 free-tier guard** shows usage bars for
the three free limits — **10 GB storage, 1M Class A ops/month,
10M Class B ops/month** — with % used and a projected date the limit
is reached at the current rate.

- **What is counted (Telnexa-tracked estimate):** storage bytes of
  every image Telnexa uploads/moves to R2 (keyed by object, so the
  same image never counts twice; cumulative, no monthly reset);
  Class A = uploads/migration/test probes Telnexa makes; Class B =
  server reads + a **browser estimate** (the site counts image loads
  from the R2 host and reports one batched count per minute — cached
  images may not reach R2, so treat Class B as approximate). Ops
  counters reset each calendar month (UTC). Tracking starts with
  v11.4.1, so images put in the bucket by other tools are not in the
  estimate — use the Cloudflare option below for real totals.
- **Alerts:** at **70%, 85% and 95%** of any limit (editable in the
  card) the super admin gets an in-app alert + notification, an email
  (if Brevo/SMTP is configured) and a push (if configured) — once per
  threshold per month, never repeated spam. A daily check runs on the
  existing background tick; **Check R2 usage now** runs it immediately.
- **Hard guard (default ON):** at **95% of storage** (editable) new
  R2 uploads pause and images fall back to database storage, with a
  red banner in Admin. The site never breaks and R2 stays inside the
  free tier until you free space, upgrade Cloudflare, or turn the
  guard off in the card.
- **Optional real totals:** set `CF_API_TOKEN` + `CF_ACCOUNT_ID` on
  Lightsail (new deployment) and the daily check fetches real bucket
  storage/object/Class A/Class B figures from Cloudflare's GraphQL
  analytics API, shown under the bars. Create the token at Cloudflare
  dashboard → My Profile → API Tokens → Create Token with **Account
  Analytics Read** for your account; `CF_ACCOUNT_ID` is the Account
  ID on the R2 overview page. Both are server-only secrets — never
  put them in the frontend or GitHub. Without them everything above
  still works from Telnexa's own counters.
