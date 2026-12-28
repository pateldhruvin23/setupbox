# SetupBox on AWS (v10.3.1) — step by step

v10.3.1 adds the no-local-Docker path: GitHub Actions builds
`server/Dockerfile` and publishes a **public** image to GitHub
Container Registry (GHCR) that Lightsail pulls directly:
`ghcr.io/pateldhruvin23/setupbox-server:latest`. No Docker, AWS CLI
or AWS access keys on your Mac. **Public image = public code** —
anyone can download and read it, exactly like a public GitHub repo.
That is safe only because no secrets are in the image: `server/.env`
is excluded by `server/.dockerignore` and the Dockerfile never
copies it. Every secret stays an environment variable typed into
the Lightsail console only. Never bake a key into the code/image.

You create the AWS project yourself; this folder makes the deploy
copy-paste. **Never paste AWS keys, connection strings or passwords into
chat, GitHub or screenshots.** Every value below is a placeholder you fill
in inside the AWS console only.

## Read this first — honest costs

- The new AWS experience (https://settings.aws.com/projects) gives new
  customers **$100 in credits, up to $100 more for activities**, on a
  **Free Plan that ends after 6 months or when credits run out**. While
  on the Free Plan AWS does not bill you; after that the account is
  suspended unless you upgrade to the Paid Plan.
- **Spend limits are a Paid Plan feature** (minimum $20/month, per
  project; AWS pauses the project at the limit). On the Free Plan there
  is no spend limit to set — the protection is that AWS cannot charge
  you, but the site *will* stop when credits/6 months end.
- A project = one AWS account in **one Region assigned by AWS** from
  your contact address (UK address → normally eu-west-2 London). You
  cannot change it later, so check it on the project page.
- **App Runner is closed to new customers** (since 30 Apr 2026). A brand
  new AWS project cannot use it. Use **Lightsail Containers** (simplest,
  flat price) or **ECS Express Mode / Fargate** (AWS's recommended
  replacement). `apprunner.yaml` is included only for accounts that
  already had App Runner.
- Rough monthly cost once credits end (check current pricing in your
  Region before creating anything):
  | Piece | Choice | Approx |
  |---|---|---|
  | Backend | Lightsail Containers Micro (0.25 vCPU, 1 GB, 1 node, 500 GB transfer) | **$10/mo flat** (Nano 512 MB $7 — tight) |
  | Backend | ECS Express/Fargate 0.25 vCPU + ALB | ~$25/mo (ALB is most of it) |
  | Frontend | Amplify Hosting | ~$0 at small traffic (free allowances; then $0.01/build-min, $0.15/GB served) |
  | Database | **External Aiven Free / Neon (recommended)** | **$0** |
  | Database | RDS PostgreSQL db.t4g.micro + 20 GB | ~$14/mo, bills 24/7 |
  | Database | Aurora Serverless v2 (0 ACU min, auto-pause) | $0 idle + $0.12/ACU-hour awake + storage/IO |
  | Media | S3 bucket | ~$0.023/GB-month + requests/egress |
  | Media | Cloudflare R2 (S3-compatible, same env vars) | 10 GB free, egress free |
- So the sensible AWS shape is: **Lightsail Micro backend + Amplify
  frontend + external free database + S3/R2 media ≈ $10/mo after
  credits**, and $0 while credits last. Delete anything you stop using;
  idle AWS resources keep billing until deleted.

## Architecture

```
Browser/TV/phone
  -> Amplify Hosting (client/ React build, VITE_API_URL baked in)
  -> Backend container (server/Dockerfile) on Lightsail / ECS Express
       -> DATABASE_URL  -> Aiven Free / Neon PostgreSQL (external, free)
       -> MEDIA_S3_*    -> S3 or R2 bucket (uploads; DB stores link only)
```

Socket.IO note: run **one backend instance** (the default everywhere
below). Realtime state is in that instance's memory; scaling to 2+
instances needs sticky sessions + a Socket.IO adapter, which v10.3.1 does
not add. One Micro instance is plenty for a household/small audience.

## Step 0 — push v10.3.1 to GitHub and publish the image

1. Push v10.3.1 using the push commands from the delivery message
   (repo `pateldhruvin23/setupbox`, branch `main`). Includes all of
   v10.3 — push this one instead.
2. On GitHub open the repo → **Actions** tab → workflow
   **"Build backend Docker image"**. The push triggers it automatically
   (it also runs on any later `server/**` push, or manually via
   **Run workflow**). Wait until it shows a green tick — a few minutes.
   It builds `server/Dockerfile` for `linux/amd64` and publishes
   `ghcr.io/pateldhruvin23/setupbox-server:latest` plus a
   `:sha-<commit>` tag, using only the built-in `GITHUB_TOKEN`
   (`packages: write`). No Docker/AWS keys on your computer.
3. **Make the package public (once, after first publish):** GitHub
   profile → **Packages** → **setupbox-server** → **Package settings**
   → **Change visibility** → **Public** → confirm. First publish can
   default to private or inherit the repository visibility, and
   Lightsail cannot pull a private image without credentials — if the
   Lightsail deployment later fails to pull, this step is why.

## Step 1 — create the AWS project

1. Go to https://settings.aws.com/projects and sign up / sign in.
2. Create a project named `setupbox`. Note the assigned Region
   (expect eu-west-2 London for a UK address) and your credit balance /
   Free Plan end date on the project page.
3. Open the project → **Open console**. Everything below happens in
   that Region. If a service below is not offered on the Free Plan in
   your account, stop and use the rollback path (Render/Vercel) instead
   of upgrading just to test.

## Step 2 — database (keep it external and free)

Recommended: keep `DATABASE_URL` pointing at **Aiven Free PostgreSQL**
(or your Neon project once its quota resets). No VPC, no RDS bill, and
SetupBox already auto-migrates the schema on boot — **no manual SQL**.

Only choose RDS/Aurora if you specifically want everything inside AWS:
RDS db.t4g.micro bills ~$14/mo around the clock; Aurora Serverless v2
with **minimum 0 ACU** pauses when idle but takes ~15s to resume and
needs the backend in the same VPC (ECS yes; Lightsail Containers no —
you would have to make the database publicly accessible, which is not
recommended). Export/backup your current database before any switch,
and remember a quota-suspended Neon project cannot be exported until
it resets or is upgraded.

## Step 3 — media bucket (S3 or R2)

Optional but recommended — uploads stop bloating the database.

AWS S3: Console → S3 → Create bucket `setupbox-media-<something-unique>`
in your project Region. For public playback links, either use a
CloudFront distribution in front of a private bucket (best) or a bucket
policy allowing public `s3:GetObject` on `setupbox/*` only. Create an
IAM user/access key with only `s3:PutObject` on that prefix for the
backend. Values go in the env table below (`MEDIA_S3_*`).

Cloudflare R2 works with the same variables: set
`MEDIA_S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`,
`MEDIA_S3_REGION=auto`, and `MEDIA_S3_PUBLIC_BASE_URL` to your R2
public/custom domain. 10 GB free, egress free.

Without `MEDIA_S3_*`, uploads keep working exactly as before (stored in
the DB, served via cached `/api/media` refs).

## Step 4 — backend container

### Option A (recommended): Lightsail Containers + public GHCR image

Your service (already created): **`setupbox-server`**, Micro ×1,
London (eu-west-2), public domain
`setupbox-server.yfjtr8xpwn01j.eu-west-2.cs.amazonlightsail.com`.
(Starting fresh instead: Console → Lightsail → Containers → Create
container service → your project Region → power **Micro** ($10/mo),
scale **1**, name `setupbox-server`, skip the example deployment.)

1. Finish Step 0 first: v10.3.1 pushed, Actions workflow green, GHCR
   package `setupbox-server` set to **Public**.
2. Lightsail → Containers → **setupbox-server** → **Deployments** tab →
   **Create deployment** → **Specify a custom deployment**.
3. Container name: `setupbox-server`.
   Image: `ghcr.io/pateldhruvin23/setupbox-server:latest`
   (public registry image — no registry username/password needed).
4. Open ports: **4000**, protocol **HTTP**.
5. Public endpoint: container `setupbox-server`, port **4000**;
   health check path `/api/ping` (needs no database, so it stays
   healthy even while the DB is degraded).
6. Environment variables (table below), at minimum:
   `DATABASE_URL` (external Aiven/Neon — console only), `JWT_SECRET`
   (long random string you invent — console only),
   `CLIENT_ORIGIN` + `APP_URL` (frontend URL; use the current Vercel
   URL until Amplify is live, then update), `ADMIN_EMAILS` (your
   email), `HOSTING=aws`, `DB_SAVER=1`, `PORT=4000`, and
   `PUBLIC_API_URL=https://setupbox-server.yfjtr8xpwn01j.eu-west-2.cs.amazonlightsail.com`.
   Optional: `YOUTUBE_API_KEY`, `BREVO_API_KEY`/`EMAIL_FROM`,
   `VAPID_*`, `MEDIA_S3_*`, `STRIPE_*`.
7. **Create deployment** and wait until it is **Active**. Then verify:
   `https://setupbox-server.yfjtr8xpwn01j.eu-west-2.cs.amazonlightsail.com/api/ping`
   returns `{"ok":true}` and `/api/health` shows version `10.3.1`,
   `hosting.provider: "aws"`, `degraded: false` (degraded true means
   the database is still unreachable/quota-suspended — the container
   itself is fine, fix `DATABASE_URL`/DB quota).
8. That Lightsail URL is your backend URL for Amplify `VITE_API_URL`
   (Step 5) and `PUBLIC_API_URL` above.

**Redeploy a new version later:** push to `main` → GitHub Actions
publishes a new `:latest` image (wait for green) → Lightsail →
setupbox-server → Deployments → **Create deployment** with the same
image name `ghcr.io/pateldhruvin23/setupbox-server:latest` (copy the
previous deployment's ports/env) → Lightsail pulls the fresh image.
Lightsail does not auto-pull `:latest`; creating a new deployment is
what updates it. To roll back, deploy the older `:sha-<commit>` tag
instead.

### Option B: ECS Express Mode (Fargate)

1. Console → ECR → create repository `setupbox-server`, push the image
   built from `server/Dockerfile` (commands are shown in ECR).
2. Console → ECS → Express Mode → create service from that image:
   container port 4000, health check `/api/ping`, **desired/min tasks
   1, max 1** (Socket.IO single-instance note above), env vars below.
3. Note the HTTPS URL it creates. Remember the ALB bills even when idle.

### Option C: App Runner (existing customers only)

If your account already had App Runner before 30 Apr 2026, create the
service from the GitHub repo with source directory `server` and the
included `aws/apprunner.yaml` settings (port 4000, health `/api/ping`,
min 1 / max 1 instances). New projects: this will not be available.

## Step 5 — frontend on Amplify Hosting

1. Console → Amplify → Create app → GitHub → repo
   `pateldhruvin23/setupbox`, branch `main`. Amplify reads the included
   `amplify.yml` (monorepo app root `client/`).
2. Environment variables: `VITE_API_URL=https://<your-backend-url>`
   (no trailing slash).
3. Deploy. Then App settings → **Rewrites and redirects** → add:
   Source `/<*>` → Target `/index.html` → Type **404-200**
   (SPA deep links like /tv and /remote need this).
4. Note your Amplify URL, e.g. `https://main.<app-id>.amplifyapp.com`.
   Add a custom domain later in the same screen if you want one.
   S3 + CloudFront is the alternative (upload `client/dist`, set the
   403/404 error response to `/index.html` 200) — Amplify is less work.

## Step 6 — connect the two halves

On the backend service, set/update and redeploy:

- `CLIENT_ORIGIN=https://main.<app-id>.amplifyapp.com` (comma-separate
  extra domains; `*.amplifyapp.com` branch previews are already allowed
  by the server's CORS checker)
- `APP_URL=` same Amplify URL (email links)
- `PUBLIC_API_URL=https://<your-backend-url>` (share-card images)

Environment variable changes need a redeploy/restart to take effect.

## Step 7 — verify

```bash
curl https://setupbox-server.yfjtr8xpwn01j.eu-west-2.cs.amazonlightsail.com/api/ping
                                             # {"ok":true}
curl https://setupbox-server.yfjtr8xpwn01j.eu-west-2.cs.amazonlightsail.com/api/health
                                             # version 10.3.1,
                                             # hosting.provider "aws",
                                             # mediaStorage.configured,
                                             # degraded false
```

Then open the Amplify URL, log in, open `/tv` and `/remote`, and check
the guide matches what plays. First account: register with an email
listed in `ADMIN_EMAILS` to become super admin.

## Environment variables (backend)

| Variable | Required | Value |
|---|---|---|
| `PORT` | set by platform | `4000` |
| `HOSTING` | recommended | `aws` |
| `DATABASE_URL` | yes | Aiven/Neon PostgreSQL connection string (console only) |
| `JWT_SECRET` | yes | long random string you invent |
| `CLIENT_ORIGIN` | yes | Amplify/custom frontend URL(s), comma-separated |
| `APP_URL` | yes | same frontend URL |
| `PUBLIC_API_URL` | recommended | `https://setupbox-server.yfjtr8xpwn01j.eu-west-2.cs.amazonlightsail.com` |
| `ADMIN_EMAILS` | recommended | your email (super admin) |
| `YOUTUBE_API_KEY` | for search/import | your YouTube API key |
| `BREVO_API_KEY`, `EMAIL_FROM` | for email | Brevo API key (`xkeysib-…`) + verified sender |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | for push | from `cd server && npm run vapid` |
| `MEDIA_S3_BUCKET` | for S3/R2 media | bucket name |
| `MEDIA_S3_REGION` | for S3/R2 media | `eu-west-2` (R2: `auto`) |
| `MEDIA_S3_ACCESS_KEY_ID` | for S3/R2 media | access key id (console only) |
| `MEDIA_S3_SECRET_ACCESS_KEY` | for S3/R2 media | secret access key (console only) |
| `MEDIA_S3_ENDPOINT` | R2/custom only | `https://<account-id>.r2.cloudflarestorage.com` |
| `MEDIA_S3_PUBLIC_BASE_URL` | recommended | public/CDN base URL for media links |
| `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID` | premium payments | Stripe secret key + price id |
| `DB_SAVER` | keep | `1` (protects free DB quota) |

Frontend (Amplify): only `VITE_API_URL`. Never put secrets in the
frontend — anything `VITE_*` is public in the browser bundle.

## Rollback to Render + Vercel

Nothing in v10.3.1 removes the old path: `render.yaml`, `client/vercel.json`
and the GitHub keep-alive workflow still work. To roll back, point
Vercel's `VITE_API_URL` at the Render backend (or Amplify's at Render),
set Render `CLIENT_ORIGIN` to the frontend URL, redeploy both, and
delete the AWS container service/Amplify app so billing stops. The
database and media bucket are external either way, so no data moves.


## v10.4 WhatsApp OTP — deploy the OpenWA-OTP gateway separately

SetupBox does **not** embed Baileys/WhatsApp session code. It is a
client of a separately deployed
[OpenWA-OTP](https://github.com/UmangSattawan/OpenWA-OTP) gateway,
which needs a persistent WhatsApp session (`auth_info/` + `data/`)
and a **secondary number** (Baileys = unofficial WhatsApp Web
protocol; ban risk — never use your main/personal number).

Recommended shape — **second Lightsail container service** (separate
from `setupbox-server`, so a gateway restart/ban never takes SetupBox
down, and each scales/deploys independently):

1. Lightsail → Containers → Create container service → London
   (eu-west-2) → **Micro ×1** → name e.g. `setupbox-wa-otp`.
   Cost: another ~**$10/month** (covered by the $100 free credits
   while they last; ~$20/month total for both services after).
   Running the gateway inside the existing SetupBox container is
   **not** supported: one image/one process, no persistent volume for
   the WhatsApp session, and a session loss would need re-pairing.
   A cheaper home/small-VPS host for the gateway also works — it only
   needs HTTPS reachability from the SetupBox backend.
2. Deploy the OpenWA-OTP image/code there (Node 20+, `pnpm install`,
   `pnpm build && pnpm start`, port 3000). Set a strong
   `ADMIN_PASSWORD` in its env. ⚠️ Lightsail Containers storage is
   ephemeral — if the service is redeployed/replaced, `auth_info/`
   is lost and you must re-pair the number (8-digit pairing in its
   dashboard). Keep its dashboard private/strong-password; it can
   send WhatsApp messages as your secondary number.
3. Open the gateway dashboard → **Auth**: link the secondary number
   with 8-digit pairing. → **Apps**: create app slug `setupbox`.
   Copy its endpoint (`https://<gateway-domain>/api/v1/apps/setupbox`)
   and API key (`wa_live_...`, shown once — keep it secret, never
   screenshot/paste it in chat or frontend code).
4. SetupBox backend: Lightsail → `setupbox-server` → Deployments →
   create new deployment from current → add env vars
   `WA_OTP_GATEWAY_URL=https://<gateway-domain>/api/v1/apps/setupbox`
   and `WA_OTP_API_KEY=wa_live_...` (keep all existing env vars) →
   Save and deploy. Env changes need a new deployment to take effect.
5. Verify: `GET /api/health` on the backend shows
   `whatsappOtp: {provider:"gateway", configured:true, enabled:true}`
   and version `10.4.0`. Then on the site: Login → WhatsApp OTP tab →
   your number → code arrives on WhatsApp → login. Admin → System
   health shows masked OTP sends. Global Settings → WhatsApp OTP
   login toggle can disable it live.
6. Production alternative: skip the gateway and use official Meta
   WhatsApp Cloud API instead — set `WHATSAPP_PROVIDER=meta`,
   `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`,
   `WHATSAPP_TEMPLATE_NAME`, `WHATSAPP_TEMPLATE_LANG` on the SetupBox
   backend (approved authentication template required). No ban risk,
   per-message Meta pricing applies.
