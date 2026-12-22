# SetupBox — your TV, your channels, your phone is the remote

A set-top-box style website. Design your own channels and shows, open the
player on any TV, and control it from your phone with a remote that looks
and feels like the real thing.

- **Frontend:** React (Vite) — deploy on **Vercel**
- **Backend:** Express + Node + Socket.IO (realtime) — deploy on **Render** (free)
- **Database:** PostgreSQL on **Neon**
- **Video:** YouTube player + optional YouTube search API

## How it works

| Screen | Address | What it does |
|---|---|---|
| TV player | `/tv` | Locked full-screen player. On the TV you can **only** change volume, change channel, or tap ⌂ Home. No play/pause, no seeking, no video-site buttons. |
| Phone remote | `/remote` | A realistic physical-style remote: power/mute, guide, back, D-pad, VOL/CH rockers, play/pause, multi-digit number pad (type 102 for channel 102). Everything is controlled from here. |
| Studio | `/admin` | Create/edit/delete channels and shows, share channels with a code, manage members and roles. |
| EPG guide | `/guide` | TV-guide grid: what's on now/next on every channel, with progress bars and reminder bells. |
| Channel store | `/store` | Browse public channels and add them view-only to your account. |

Multiple phones logged into the same account — or different people you give
access to — can control the same TV at the same time. Edits to a shared
channel appear live on everyone else's screen.

**TV keys:** ↑/↓ channel · ←/→ volume · Backspace / B previous channel · Esc exits fullscreen · **F / Enter fullscreen**.
The on-screen TV controls and channel banner auto-hide after a few seconds.


## v5.2 — keep-alive (stop Render free spinning down)

Render's free tier spins the backend down after **~15 minutes with no
inbound traffic**, so the next visitor waits about a minute for it to
wake up. v5.2 keeps it awake with a tiny external ping:

- **`GET /api/ping`** — a minimal endpoint that just returns
  `{"ok":true}`. No database, no auth, no logging, so it does not
  affect the web app at all.
- **`.github/workflows/keep-alive.yml`** — a GitHub Actions workflow
  that curls `/api/ping` **every 10 minutes**. Ten minutes is enough:
  it is safely under Render's 15-minute idle limit, so pinging every
  minute would add nothing but noise. The ping has to come from
  outside (GitHub) — a timer inside the server cannot run once the
  server has already spun down.
- The frontend also fires a silent warm-up ping to `/api/ping` when
  the site first loads, so waking starts immediately. No UI effect.

After pushing, the workflow runs automatically from your GitHub repo —
check the repo's **Actions** tab ("Keep backend awake") to see the
runs; you can also press **Run workflow** there to test it manually.
Actions must be enabled for the repo. Notes:

- The **first ping may take ~1 minute** while a sleeping server wakes;
  after that responses are instant.
- GitHub scheduled workflows can occasionally be **delayed** at busy
  times, and GitHub disables scheduled workflows in forks / after
  long repository inactivity — if the server starts sleeping again,
  check the Actions tab and re-enable.
- To ping a different backend URL, set a repository variable
  `BACKEND_URL` (Settings → Secrets and variables → Actions →
  Variables). Default: `https://setupbox-2xzt.onrender.com`.
- **Free-hours warning:** keeping a service awake 24/7 uses roughly
  **720–744 of Render's 750 free instance hours per month**. That is
  fine for this one service, but do not keep other free Render
  services awake the same way — if the hours run out, Render suspends
  your free services until the next month. A paid Render instance is
  the guaranteed always-on option.
- To turn keep-alive off: delete `.github/workflows/keep-alive.yml`
  or disable the workflow in the Actions tab.

No database changes; no manual SQL; no new environment variables.

## v5.1 — email fix (Brevo HTTPS API)

Verification / password-reset emails now send through the **Brevo
transactional email HTTPS API** when `BREVO_API_KEY` + `EMAIL_FROM` are
set. This fixes "no email arrives" on Render's free tier, which blocks
outbound SMTP ports 25/465/587 (so Gmail SMTP settings alone can never
send from Render free). SMTP is kept as a fallback for local/paid hosts.
`/api/health` reports `emailProvider: "brevo" | "smtp" | "none"`.
No database or frontend changes; no manual SQL.

### Email setup (Brevo free + Render)

1. Create a free account at [brevo.com](https://www.brevo.com).
2. In Brevo, verify your sender email: **Settings → Senders, Domains &
   Dedicated IPs → Senders → Add a sender**, enter your name + Gmail
   address, then click the confirmation link Brevo emails you. (Single
   sender verification — no domain needed.)
3. Create an API key: **SMTP & API → API Keys → Generate a new API
   key**, name it `SetupBox`, copy the key (shown once).
4. On Render → your backend service → **Environment**, add:
   - `BREVO_API_KEY` = the key from step 3
   - `EMAIL_FROM` = `SetupBox <your verified sender email>`
   - `APP_URL` = your Vercel URL, e.g. `https://setupbox-eight.vercel.app`
5. **Save Changes** and wait for Render to redeploy. Open
   `https://<your-backend>.onrender.com/api/health` — it should show
   `"emailConfigured":true,"emailProvider":"brevo"`.
6. Test: register a new account or use **Forgot password**, then check
   inbox and Spam/Promotions. Existing accounts are already verified,
   so just logging in sends nothing. If mail still fails, Render →
   **Logs** shows `[email] brevo send failed …` with the reason
   (usually an unverified sender or wrong API key).

You can delete the old `SMTP_*` variables on Render — they are ignored
while Brevo is configured. Never paste the Brevo API key into chat or
commit it to GitHub; it lives only in Render's Environment settings.

## v5 — view-only store, profile & verification, search, custom sources

- **No TV on phones** — phones see Remote/Guide/Studio/Store/Profile only;
  opening `/tv` on a phone shows a friendly block screen. TV stays on
  desktop/tablet/TV browsers.
- **Store is view-only** — adding a public channel subscribes you to it:
  watch/control it in Guide/Remote, owner edits appear live, but you
  cannot edit/delete it in Studio (server-enforced). Remove it anytime.
  Channels copied in older versions stay yours.
- **Logo fix + 500KB uploads** — logo URL now persists across refresh;
  device uploads (logo/avatar/poster) up to 500KB.
- **Studio YouTube search** — search **Videos** or **Channels** with
  thumbnails, open a channel to browse/search its videos, paste a
  channel URL/@handle, multi-select and add to your channel (duplicates
  are detected). Needs `YOUTUBE_API_KEY`; search uses API quota
  (cached 10 min server-side).
- **Playlist import reorder** — preview a playlist, drag or ↑↓ to change
  the sequence, remove items, import in your order. Shows can be
  reordered in Studio anytime.
- **Movies / episodes / custom sources** — add a movie or episode by
  direct MP4/WebM/HLS (.m3u8) URL or a legal embed URL, with poster,
  season/episode numbers. TV plays them locked like YouTube shows.
  **Only add content you have the rights to use.** Direct URLs must be
  https and CORS-permissive; some embed sites refuse framing.
- **Screensaver settings in Studio** — on/off, delay, 12/24h clock,
  weather + city, photos, pairing/QR, and "Show on TV now" test.
  Fixed: screensaver now actually activates when idle/paused.
- **Quality that applies + restart** — remote quality forces the player
  (reload-at-position if needed) and shows Requested → Playing;
  YouTube may still cap by connection. New ↺ Watch-from-start button.
- **Guide organised** — sticky channel column, time ruler, now-line,
  search/filter; mobile now/next cards.
- **Install banner + PWA topbar fix** — phones get "Add to Home Screen"
  (iOS instructions included); safe-area padding fixes the blurred/
  invisible topbar when opened from the home screen.
- **Profile & account verification** — `/profile` with avatar, display
  name, change email/password, logout everywhere, delete account.
  New accounts verify by email; unverified accounts can watch/use the
  remote but cannot publish/share/guest until verified. Existing
  accounts are grandfathered verified. Forgot/reset password included.
  **Real emails use the Brevo HTTPS API** (see "Email setup" below) —
  Render's free tier blocks outbound SMTP ports 25/465/587, so Gmail
  SMTP cannot send from Render free. SMTP remains a fallback for local
  development / paid hosts. Auth endpoints are rate-limited.
- TV on-screen **⌂ Home** button goes to the main screen; remote Back
  still means previous channel. **Esc exits fullscreen.**

## v4 — premium cinema redesign + TV fullscreen

- **New look:** deep petrol-teal "Cinema" theme with sky-cyan pill buttons,
  glass cards, poster artwork from your own shows faded into page backdrops,
  Sora + Manrope type, and smooth animations (page transitions, staggered
  cards, hover shine, aurora drift, Ken Burns screensaver). Light theme and
  accent colours still work in the theme picker; "Cinema" is the new default.
- **Remote reorganised:** grouped zones — Display, Channel & Volume,
  Playback, More — with the number pad behind a toggle and pairing / guest /
  lock / theme controls in a tidy settings section below the remote.
- **TV fills the whole browser window** in any browser (no margins, no
  scrollbars, ambient blurred backdrop instead of black bars). One honest
  browser rule: a page **cannot** go true-fullscreen by itself on load —
  tap the "Tap for fullscreen" prompt once (or press **F** / **Enter**, or
  tap anywhere) and it goes fullscreen and stays there. Esc exits; the
  auto-hiding TV controls have a fullscreen button to re-enter. The TV also
  keeps the screen awake (Wake Lock) and hides the cursor when idle.
  Installed as a PWA it opens fullscreen automatically.

## Advanced features (v3)

- **EPG programme guide** — `/guide` and the remote's GUIDE button show
  now/next/upcoming for every channel with times and a progress bar.
  Tap a row on the phone to switch the TV. The TV can show a
  display-only guide overlay when opened from the phone.
- **Scheduled shows** — in Studio, give a show a start time and duration.
  Schedules repeat **daily**: the channel runs like real TV, the right
  show is on when you tune in (mid-show, like broadcast), and the TV
  auto-switches when the next scheduled show starts. Shows without a
  time rotate by duration (30 min default).
- **Channel logos & numbers** — every channel gets a number (101, 102…)
  and a logo (image URL or upload, max 500KB). Type the number on the
  remote keypad to jump straight there.
- **Screensaver** — idle/paused TV shows a clock, date, live weather
  (Open-Meteo, no key needed) and rotating photos, with the pairing
  code and QR still visible. Delay selectable on the TV idle screen.
- **Picture quality** — Auto / 360 / 480 / 720 / 1080 from the phone
  remote. Best-effort: the video player may still adapt quality to
  your connection.
- **Voice control** — mic button on the remote ("channel up",
  "change to Music", "channel 102", "volume up", "pause"…). Needs a
  browser with speech recognition (Chrome/Android best; Safari support
  is limited) — a typed command box is always available as fallback.
- **QR pairing** — scan the QR on the TV with your phone camera; the
  remote opens and pairs automatically after login. Typed code still works.
- **Guest mode + remote lock** — owner creates guest access with a code
  + PIN that expires (1/6/24 hours) and can be revoked; guests control
  the TV without an account. Owner can also lock the remote so only
  their own phones work.
- **Who's controlling** — the TV briefly shows who did what
  ("Dhruvin changed channel to Music").
- **YouTube playlist import** — Studio → paste a playlist link and it
  becomes a channel (up to 100 videos, with durations).
  **Needs `YOUTUBE_API_KEY`** on the backend (same key as search).
- **Auto-next show** — when a show ends, the next show in the channel
  starts automatically.
- **Channel store** — mark a channel public in Studio and it appears
  in `/store` for anyone to browse and add (they get their own copy).
- **Installable app (PWA)** — "Install app" button / Add to Home
  Screen on phone; opens full-screen like a real app.
- **Themes** — dark/light mode + 5 accent colours, saved to your account.
- **Show reminders** — bell on any upcoming show in the guide; you get
  an in-app + browser notification before it starts. Notifications fire
  while the app/browser is open (true background push would need a
  push service — not included).

---

## 1. Run it locally (demo mode, no database needed)

```bash
cd set-top-box
npm run install:all
cp .env.example server/.env
npm run dev:server     # terminal 1 — backend  http://localhost:4000
npm run dev:client     # terminal 2 — website  http://localhost:5173
```

Open http://localhost:5173 and login with the demo account:

- Email: `demo@example.com`
- Password: `demo1234`

Demo mode keeps data in memory (it resets when the server restarts) until
you connect Neon below.

### Open it on your phone (same Wi-Fi, before deploying)

The client already starts with `--host`, so the terminal prints a
**Network** address like `http://192.168.1.25:5173/`. On your phone
(same Wi-Fi as your computer) open that address with `/remote` at the end:

```
http://192.168.1.25:5173/remote
```

Use your actual Network IP. Don't type `localhost` on the phone — on the
phone that means the phone itself. If macOS asks to allow incoming
connections for Node, click **Allow**.

---

## 2. Database — Neon PostgreSQL

1. Create a free project at https://neon.tech and copy its connection string.
2. In Neon's **SQL Editor**, run **`neon-database.sql`** (in this folder).
   It creates all tables and is safe to run more than once.
3. Optional: run **`neon-seed-demo.sql`** too, so the demo login
   (`demo@example.com` / `demo1234`) and demo channels exist in Neon.
   Delete the demo user before going public.
4. Put the connection string in `server/.env`:

   ```ini
   DATABASE_URL=postgresql://user:password@your-neon-host/neondb?sslmode=require
   ```

> **Already have the old database?** You don't need to run anything.
> All new v3 columns/tables (channel numbers/logos, schedules, guest
> sessions, reminders, themes, quality…) are added automatically by
> the server on boot (auto-migration). `neon-update.sql` is included
> only if you prefer to run them yourself.

---

## 3. Push the code to GitHub

Your repo: https://github.com/pateldhruvin23/setupbox

Copy the new files over your old project folder (keep your `server/.env`), then:

```bash
cd set-top-box
git add .
git commit -m "v3: EPG, schedules, voice, QR pairing, guest mode, store, PWA, themes"
git push
```

Your `server/.env` is in `.gitignore`, so your Neon password and YouTube
API key are **never** uploaded. Only `.env.example` (empty placeholders) goes up.

First time ever (empty repo)?

```bash
git init
git add .
git commit -m "Initial commit: SetupBox website"
git branch -M main
git remote add origin https://github.com/pateldhruvin23/setupbox.git
git push -u origin main
```

---

## 4. Deploy the backend on Render (free) — do this first

1. Go to https://render.com → **New → Web Service** → connect the `setupbox` repo.
   (Or **New → Blueprint** — this repo includes a ready `render.yaml`.)
2. Settings:
   - **Root Directory:** `server`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance type:** Free
3. Environment variables:

   | Key | Value |
   |---|---|
   | `DATABASE_URL` | Your Neon connection string |
   | `JWT_SECRET` | Any long random string |
   | `YOUTUBE_API_KEY` | Your YouTube API key (needed for search + playlist import; pasting video links works without it) |
   | `CLIENT_ORIGIN` | Leave blank for now — you fill it in step 6 |

4. Deploy and copy your backend URL, e.g. `https://setupbox-api.onrender.com`.
   Check it works: open `https://setupbox-api.onrender.com/api/health` —
   you should see `{"ok":true,...}`.

> Render's free tier sleeps after ~15 minutes idle, so the first load
> after a break can take up to a minute to wake up. That's normal.

## 5. Deploy the frontend on Vercel

1. Go to https://vercel.com → **Add New → Project** → import the `setupbox` repo.
2. Settings:
   - **Root Directory:** `client`
   - **Framework Preset:** Vite (auto-detected)
3. Environment variable:

   | Key | Value |
   |---|---|
   | `VITE_API_URL` | Your Render backend URL from step 4, **no slash at the end** |

4. Deploy and copy your frontend URL, e.g. `https://setupbox.vercel.app`.

## 6. Connect them (CORS)

Back in Render → your service → **Environment** → set:

```
CLIENT_ORIGIN=https://setupbox.vercel.app
```

(use your real Vercel URL). Save — Render redeploys automatically.
Now open your Vercel URL on the TV (`/tv`) and phone (`/remote`) from
anywhere. No same-Wi-Fi needed anymore.

---

## Environment variables reference

**Backend** (`server/.env` locally, Render dashboard in production):

```ini
PORT=4000
CLIENT_ORIGIN=http://localhost:5173
DATABASE_URL=postgresql://user:password@your-neon-host/neondb?sslmode=require
JWT_SECRET=any-long-random-string
YOUTUBE_API_KEY=
```

**Frontend** (Vercel dashboard; leave empty locally — Vite proxies `/api`):

```ini
VITE_API_URL=https://setupbox-api.onrender.com
```

## Project structure

```
set-top-box/
  README.md                 this file
  neon-database.sql         run in Neon SQL Editor (creates all tables)
  neon-seed-demo.sql        optional demo login + channel for Neon
  neon-update.sql           optional; server auto-migrates anyway
  render.yaml               Render Blueprint (free backend)
  .env.example              backend env template -> copy to server/.env
  client/                   React frontend (Vercel Root Directory)
    vercel.json             SPA routing for /tv /remote /admin /guide /store
    .env.example            VITE_API_URL template
    src/App.jsx             home, login, TV, remote, studio, EPG, store
    public/                 PWA manifest, service worker, app icons
    src/styles.css          full design system
    src/api.js              API + Socket.IO client (VITE_API_URL aware)
  server/                   Express backend (Render Root Directory)
    schema.sql              database schema (auto-created on boot)
    src/index.js            API routes + Socket.IO realtime + remote logic
    src/store.js            PostgreSQL / in-memory data layer + auto-migration
    src/schedule.js         daily schedule / EPG now-next engine
    src/youtube.js          YouTube URL/playlist parsing helpers
```

## Honest notes

- **Video branding:** the TV player hides the video site's controls,
  title and buttons (controls off, click-shield overlay, our own banner
  and controls only). The embedded player may still show minimal
  branding briefly in some situations (for example while buffering),
  because that is part of the embed itself. A 100% white-label player
  with zero third-party branding would need licensed/self-hosted video
  content instead of embeds.
- **Sound on TV:** browsers block sound until someone interacts with the
  page, so the TV starts muted with a "Tap for sound" pill. One tap (or
  any TV control/key) enables sound.
- **Before going public:** delete the demo user, and note that account
  registration currently lets a user request the `admin` role (demo
  convenience in `server/src/index.js`) — lock that down for a public launch.
- **Render free sleep:** see step 4. Upgrade the instance if the wake-up
  delay bothers you.
- **Login says "Request failed (404)" on Vercel?** The frontend isn't
  connected to the backend: deploy Render first, set `VITE_API_URL` on
  Vercel to the Render URL, then **redeploy Vercel** (env vars only
  apply to new deployments), and set `CLIENT_ORIGIN` on Render.
- **Voice / quality / notifications:** see the limitations noted under
  Advanced features above — they depend on browser/player support.
