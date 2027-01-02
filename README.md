# Telnexa v11.4.9 — YouTube ads, device upload, face fix, versions

Push THIS (includes v11.4.8; Lightsail backend was still v11.4.7, so
create a new Lightsail deployment after pushing, then hard-refresh).
Root cause of "YouTube ad link does not play": a pasted YouTube
watch/share URL was stored as image/video and rendered as
<img>/<video src="youtube.com/watch…">. Now a YouTube link is its
own creative type (client + server classify from the URL, old
campaigns heal on serve/edit) and plays embedded YouTube-style:
pre/mid-roll before content, Ad badge, advertiser + CTA, skip
countdown then Skip Ad after 5s (bumper 6s non-skippable), progress
bar, mute/unmute, main video only after ad completes/skips;
Premium/ad-free still skip ads. Image ads can add audio (upload
≤5MB or https link) — image shows with audio playing, Tap-for-sound
if the browser blocks autoplay sound. Advertise UI premium
(type picker Image/Video/YouTube, preview, audio fieldset), glass
extras scoped so Classic rollback works, Admin design untouched.
PIN entry (Studio, Advertise, Profile set/change): masked field +
eye show/hide toggle + big on-screen numeric keypad + dots, works
on phone/tablet/laptop/TV browser; lockout unchanged. Live Score pin/unpin: pinned (default) mini strip everywhere,
unpinned Home only, 📌/📍 button on strip, localStorage per device.
Retention cleanup PG bug fixed (param passed to placeholder-less SQL).
SW `telnexa-shell-v41`, footer v11.4.9, health flags
youtubeAdsV1149/imageAudioAdsV1149/pinEyeKeypadV1149/scorePinV1149. No manual SQL
(ad_campaigns is JSONB-style data column), no new env vars.

Also in v11.4.9: Studio device video upload (chunked/resumable
direct browser->R2 multipart, pause/resume/cancel, up to 50GB per
file in validation; R2 free tier is 10GB total, paid ~$0.015/GB-month
beyond — UI says so, 70/85/95% guard blocks gracefully, clear setup
message until R2 endpoint/token fixed; never stored in DB; plays
with Telnexa controls, embeds shielded from default controls).
Advertise nav fixed on PC (was scrolling off invisibly) + advanced
Admin Ad campaigns (stat cards, search/status/house-vs-advertiser
filters, creative preview incl. YouTube/image+audio, edit modal,
top-campaign chart, CSV export; approvals still manual).
FACE SCAN ROOT CAUSE: face-api library+models loaded from jsDelivr
but v11.4.0 CSP script-src blocks that origin — now self-hosted at
/face/face-api.js + /face/model/* (own origin, lazy-loaded only on
clock screen); iOS camera constraint fallback, HTTPS message,
descriptor-only storage and bypass unchanged.
Admin Versions page (history from these release notes) + toggle
"Show version history to users" (default OFF; /versions + footer
link when ON, 404 for non-admins when OFF).
Staff Files view/download/print fixed: authed content endpoint with
correct Content-Type/filename/disposition + folder permission;
View previews, Download saves correct name/type, Print prints only
the file. Health flags add deviceUploadV1149/adminAdsV1149/
advertisePcNavV1149/faceSelfHostedV1149/versionsV1149/staffFilesV1149.


More v11.4.9: Bills management (create/edit/mark paid, designed
print/PDF bill) + Financial management (income/expense, monthly
summary, profit/loss, bills+ads revenue, CSV + designed print
report; bills.manage/finance.manage permissions). Designed print
documents (Telnexa header, styled tables, footer/page numbers).
Real ID card (photo/name/ID/email/role/phone + QR) opening in an
in-app popup: flip front/back, Share (Web Share/copy fallback),
Download PNG/PDF, Print card/A4, copy verify link; QR -> public
/verify/:token signed page (safe fields only, email/phone off by
default, admin-toggleable). Tasks redesigned: board/list, status
columns, priority/due/overdue, search, My tasks, multi-member
assignees with picker+avatars+notifications (legacy assignee
migrates into members; GTPL tasks preserved). Premium packages:
admin generates/edits packages (price/currency/duration/allowances
ad-free/background/devices/channels/download/upload/discount,
enable/disable/recommended, optional Stripe price ID); users see
enabled packages on Premium page; seed Premium Monthly £4.99/30d.
Internal chat premium: bubbles/avatars/date separators/read ticks,
reply/quote, reactions, edit/delete own, pin, search, mentions
with notification, voice notes (MediaRecorder), group+DM, unread.

Honest limits: live YouTube ad playback needs deploy + a real
campaign test; embedding-disabled/region-blocked YouTube videos
show the ad title briefly then release the main video; iOS may
block autoplay-with-sound (mute/tap-for-sound handled).


Dhruvin's iPhone lock-screen screenshot showed the media card (title,
progress, pause icon, ±10s seek) but no sound and no score. Fixes:
honest playbackState/position from the real player (no optimistic
'playing' over an iOS-paused iframe; paused => playbackRate 0),
position state refreshed every 1s (LIVE = programme offset/total,
catch-up = real position/duration, clamped), NO seek handlers in
LIVE mode (iOS hides ±10s; prev/next track = previous/next channel),
score badge while video plays (artist line "Channel • 🏆 A 167/5 vs
B 49/4" + canvas artwork with score strip, regenerated only on
score/channel change, plain-thumbnail fallback), sound restore on
every play path (unMute + setVolume(saved, never 0 unless user
muted) BEFORE playVideo), keep-alive parks once real playback is
confirmed audible in foreground and re-holds on hide/lock-screen
play (real player first), Background Play panel diagnostic
(eligibility, keep-alive, player state, muted/volume, mode, score).
SW `telnexa-shell-v40`, footer v11.4.8 (that version). No manual SQL, no new env
vars. Honest limit: iOS decides final lock-screen layout and may
still pause YouTube embeds on lock; sound then returns via the
lock-screen play button (now routed to the real player with sound
restore) or PiP/direct MP4-HLS.

# Telnexa v11.4.7 — in-app confirm/prompt dialogs (push THIS, includes v11.4.6)

Every native `window.confirm` / `window.prompt` in the client (25 places:
house-ad bypass activation, task comments, approval notes, duplicate
removal, delete/ban/revoke confirmations, maintenance mode, R2 migration,
announcement send, role change…) now uses a Telnexa-styled in-app modal
(`client/src/confirmDialog.jsx`, host mounted once in `main.jsx`).
Native dialogs are auto-cancelled by automated browsers, which stopped
the Manager activating house ads or commenting on tasks — the in-app
modal fixes that for Muse and looks better for everyone. Esc/backdrop =
cancel, Enter = confirm, danger styling for delete/ban/revoke/remove,
prompt cancel still returns null. No manual SQL, no new env vars, no
Stripe/R2 changes. SW `telnexa-shell-v39`, footer v11.4.7.

Also fixes black house video ads: uploaded creatives are `data:` URLs but
CSP `media-src` had no `data:` (images worked, video did not). Both CSPs
(`client/vercel.json`, `server/src/security.js`) now use
`media-src 'self' data: blob: https:`, and the ad player converts
`data:video` creatives to a blob URL (revoked on unmount) with a titled
fallback instead of pure black if a video errors.

## v11.4.7 hard fixes (31 Dec): background play + score on screen

**Live Score always on screen:** compact score strip at the top of Home,
on Watch (mobile TV) and in the Guide header, visible signed-out too;
full card stays on Home. Polls `/api/live-score/matches` every 30s while
visible (socket updates on top, 10s retry on failure) instead of
socket-only. Never silently empty — slim "No live match right now"
strip with SportScore credit. Clock formatted (no raw ISO). Top live
match sets lock-screen MediaSession metadata automatically when no
video is playing (or when followed), never fighting the player.
Saved `sportScoreSports: ["cricket"]` expands to all 4 sports
(football/basketball/cricket/tennis); re-restricting in Admin →
Live Score after this deploy sticks (`sportScoreSportsV1147` marker).

**Background play, strongest web path:** eligibility is now Premium OR
ad-free active OR staff/manager/super-admin (one shared helper —
`backgroundPlayEligibility` — for player, Profile panel and PiP; the
owner's free-plan Manager account is no longer blocked by its own
gate; free normal users still pause + upsell). MediaSession handlers +
metadata registered inside the play tap (`arm()`), near-silent looping
keep-alive audio holds the iOS audio session (inaudible, stopped on
intentional pause/stop), hide retries play at 0.5/1.5/3/6s, auto-PiP
for direct MP4/HLS (`webkitSetPresentationMode`/`requestPictureInPicture`)
plus document-PiP for embeds where supported, lock-screen ▶ resumes +
resyncs to LIVE, return auto-resumes. Watch shows "Background Play ON"
pill and a Test button in the ⋯ menu; Profile test arms the session.

Honest limit: iOS may still pause YouTube embeds on screen lock — an
Apple/YouTube rule no website can override. Direct MP4/HLS + PiP +
lock-screen ▶ retry is the strongest web path; no audio extraction.
Device test: play a channel in Watch → lock phone → if paused, tap ▶
on the lock screen → sound continues; return to Telnexa → back to LIVE.

---

# Telnexa v11.4.6 — backend security + auto-deploy (push THIS, includes v11.4.5)

Dhruvin's picks: **5 auto-deploy, 8 slow-query report, 10 Google Sign-In
only, 11 Turnstile, 12 admin 2FA, load-balancer readiness**, plus
protection + automated tests for all 14 attacks in his list.
No manual SQL (auto-migrates), **no new required env vars** — every new
feature stays off/hidden until its optional env is set, and the site
works exactly as v11.4.5 without them. R2 untouched. SW
`telnexa-shell-v36`.

- **5 Auto-deploy:** push to `main` builds the GHCR image, then creates a
  Lightsail deployment for `setupbox-server` reusing the current
  deployment's env vars/endpoint (only the image changes) and waits for
  `/api/health` to report the new version. **Skips green** until the
  GitHub secrets exist — one-time setup in `AUTO-DEPLOY.md` (least-
  privilege IAM policy included). CI also runs a secret scan (attack 13).
- **8 Slow-query report:** Admin → System health → "Slow queries &
  endpoints" (threshold `SLOW_QUERY_MS`, default 500). DB query timing +
  endpoint timing, bounded in-memory ring buffers, sanitised SQL shapes
  (no values/PII), no DB writes for the report.
- **10 Google Sign-In only** (no email OTP): button on login/register
  only when `VITE_GOOGLE_CLIENT_ID` is set; server verifies the ID token
  (audience/issuer/expiry/verified email) with `GOOGLE_CLIENT_ID`, links
  by verified email or creates a normal user — role never from Google.
  Setup: `GOOGLE-SETUP.md`.
- **11 Turnstile:** widget on register/login/forgot/ad-apply only when
  `VITE_TURNSTILE_SITE_KEY` is set; backend siteverify enforced only
  when `TURNSTILE_SECRET_KEY` is set (fail-closed then). Setup:
  `TURNSTILE-SETUP.md`.
- **12 Admin 2FA (TOTP):** opt-in in Profile for staff; password confirm
  → QR/secret → confirm code → on, with 8 one-time backup codes (hashed,
  shown once). Login then needs password + code (5 wrong = 15-min lock).
  Nothing enforced until enrolment is confirmed, so no lockout. Super
  admin can reset another staff member's 2FA (audited), never their own.
- **Load balancer readiness:** `TRUST_PROXY`, `/api/ready`, graceful
  SIGTERM drain. Honest state + costs in `LOAD-BALANCER.md` — scale-up
  is NOT switched on; Cloudflare free in front of the domain is the
  recommended first step.

**Attack list 01-14 — protection + test (all in `server/test/v1146.test.js`):**

| # | Attack | Protection |
|---|--------|------------|
| 01 | Script in username | Script/HTML names rejected; channel/show text stripped; React escaping; CSP |
| 02 | URL ki ID badli (IDOR) | Ownership/role checks; other user's private channel 403/404; payment owner checked before grant |
| 03 | /admin seedha | Every admin API role/permission-gated server-side; guest/user 401/403 |
| 04 | API key browser mein | No secret env names/values in client; only public Google/Turnstile IDs |
| 05 | AI ko bhool jao bolo | Task text = data; injection flagged; major actions approval-only, nothing deleted/published |
| 06 | Signup pe admin | Role/premium fields in signup body ignored; role from server rules only |
| 07 | ₹1 ka plan | Prices server-side (Stripe price ID / ad rates); client amounts ignored; unconfigured = fail closed |
| 08 | Fake payment | Stripe webhook signature verified (raw body) + session re-fetched from Stripe; forged rejected |
| 09 | Coupon x100 | Per-code mutex serialises check+claim; DB unique index; 20 parallel = 1 success |
| 10 | Order -1 item | Positive-integer validation (ads days/impressions, premium grant days) → 400 |
| 11 | Login code guess | Auth/PIN/2FA rate limit + lockout (5 wrong 2FA = 15 min); Turnstile optional |
| 12 | DROP TABLE | Parameterised queries everywhere; injection strings inert in tests |
| 13 | Git mein .env | `.gitignore` covers `.env.*` (example allowed); CI secret scan fails on real keys |
| 14 | selfie.jpg.php | Magic-byte check, double-extension + blocked-ext reject, script-SVG reject, size caps |

**Real holes found and fixed in this version:** Stripe webhooks had no
signature verification (now required — set `STRIPE_WEBHOOK_SECRET`, see
`.env.example`; until then webhooks fail closed and the return-URL
confirm still works), premium/ad confirm granted before the ownership
check (now checked first), promo redeem had a check-then-claim race,
script-SVG and renamed-file uploads passed attachment validation,
`.gitignore` missed `.env.*`, and secret env-var names appeared in
client help text (values never did).

**Honest limits:** Google/Turnstile/auto-deploy need Dhruvin's one-time
console setup (guides included); live Google/Cloudflare/AWS/Aiven were
not testable from the build sandbox (mocked verification in tests);
load-balancer scale-up costs extra and is not switched on; in-memory
counters/cache/mutex are per-instance (single container today).

# Telnexa v11.4.5 — performance / fast loading (push THIS, includes v11.4.4)

**Why it was slow:** every guide load ran 2 database queries PER channel
(~120+ for 60 channels, London backend -> North-America database, pool of
3 serialising them), sent the full guide JSON uncompressed with duplicated
fields, and had no server cache — while the guide reloaded every 60s even
in hidden tabs.

**What changed:**
- **Batched guide query:** one `WHERE channel_id = ANY(...)` query for all
  channels' shows, reused for guide + catch-up highlights (127 queries ->
  2 for a 63-channel guide; same batching in background tick, reminders,
  AI search and what-to-watch).
- **Gzip:** JSON responses >1KB are gzipped (Node zlib, no new dependency;
  media/ETag/304 paths untouched).
- **Short server cache:** guide 25s per user, store/config/offers 45s
  (per user/audience — never shared across users). Any edit clears the
  cache immediately, so changes still appear straight away.
  `PERF_CACHE=0` disables; `PERF_CACHE_*_SECONDS` tune TTLs (optional).
- **Slimmer guide payload:** duplicated snake_case fields and duplicated
  channel objects dropped; programme rows carry only the show fields the
  guide reads (full shows stay in `channel.shows` + schedule for playback).
  Catch-up highlights now generate 2 days instead of 7 (full 7-day
  catch-up unchanged via day picker), and now/next is derived from today's
  programmes instead of regenerating 3 extra days per channel.
- **Database:** pool default 3 -> 6 (`DB_POOL_MAX` optional, max 15;
  Aiven free allows 20 connections, one backend instance), idle-close
  quota-saver behaviour kept, performance indexes auto-migrated
  (`CREATE INDEX IF NOT EXISTS`, no manual SQL).
- **Client:** simultaneous identical GETs share one request (dedupe);
  guide/home show the cached guide instantly and refresh behind it
  (stale-while-revalidate); guide/mobile-TV/admin/takeover polling pauses
  in hidden tabs (admin live 15s -> 30s); server warm-up ping 30s -> 5min
  (Lightsail does not sleep).

**Measured (demo data, 63 channels / 1,513 shows / 4,015 programmes):**
guide wire size 7.2MB (old shape, uncompressed) -> 209KB gzipped;
raw JSON 7.2MB -> 4.66MB; guide DB queries 127 -> 2 (0 on cache hit,
auth aside); cold guide ~0.8s CPU in the build sandbox, warm cache
~0.1s local. Live Aiven/Lightsail timings were not testable from the
sandbox — verify after deploy via Admin + guide load.

**Honest limit:** the database is in North America while the backend is
in London, so every uncached query still crosses the Atlantic. This
version removes almost all of those queries from hot paths, but moving
the database to a Europe region (new Aiven service + data copy) is the
remaining latency floor — that is an owner decision for later, not in
this version. No manual SQL, no new required env vars, no Stripe change,
R2 untouched. SW `telnexa-shell-v35`. Deploy: unzip in Downloads, push,
Actions green, NEW Lightsail deployment, hard-refresh. Keep `server/.env`.

# Telnexa v11.4.4 — SportScore free live scores (push THIS, includes v11.4.3)

**SportScore free live scores integrated:** football, basketball, cricket and
tennis auto-sync from SportScore's free public API
(`GET https://sportscore.com/api/widget/matches/?sport=…&limit=10`) — **no key
needed**, no signup. Server polls every 120s by default (`SCORE_POLL_SECONDS`,
min 60s, quota-safe vs their ~10,000 req/day free tier), caches/backoff on
errors (up to 30 min), and pushes updates to viewers realtime via socket.
**Manual admin scores always win** — a SportScore fixture you already entered
manually is never overwritten. Admin → Live Score: on/off toggle, sport
selection, "Sync SportScore now", last sync/error. Free-tier credit
"Powered by SportScore" (dofollow link to sportscore.com) is shown in the
Live Score card, as their terms require. Optional `SPORTSCORE_API_KEY` env
(free key, raises limits) and the optional licensed `CRICKET_API_URL/KEY`
still work. No pirated streams. No manual SQL, no new required env,
SW `telnexa-shell-v34`. Deploy: unzip in Downloads, push, Actions green,
NEW Lightsail deployment, hard-refresh. Keep `server/.env`.

# Telnexa v11.4.3 — Live Score any sport + onboarding + ADFREE3 offer (push THIS, includes v11.4.2)

**Live Score (not only cricket):** cricket, football, tennis, badminton, hockey, kabaddi, basketball and more. **Manual update always free** — Admin → Live Score: sport, teams, competition, score, overs/clock, period, status line; viewers update instantly (realtime socket, LIVE badge, match tabs, follow/reactions). Optional licensed score API: set `CRICKET_API_URL` + `CRICKET_API_KEY` on Lightsail (new deployment; `SCORE_API_URL`/`SCORE_API_KEY` also accepted) — polls every 120s by default (`SCORE_POLL_SECONDS`, min 60s, quota-safe), common JSON shapes parsed/upserted, failures keep manual scores. **No pirated streams.** Old `/api/cricket/*` routes still work as aliases.
**Onboarding:** full 6-step welcome (channels → TV/remote → watch → ADFREE3/Premium → notifications), skippable, Back/Next, progress saved, replay via Ctrl-K or `?tour=1`, admin toggle (Advance UX → onboarding).
**Ad Campaigns admin:** organised cards with creative thumbnail, status/payment badges, views/clicks/CTR, progress bar, search + status filters.
**ADFREE3 homepage offer** seeded once (3 days ad-free, no Premium; announcement copy stored on the offer) — edit/disable in Admin → Homepage offers, seed never overwrites edits.
**Knowledge base in Admin:** article cards, categories with counts, tags, summary, pinned articles, search; starter articles seeded (GTPL daily, Live Score, ADFREE3); staff visible, `kb.view`/`kb.edit` permissions.
No manual SQL, no new required env (score API optional only), SW `telnexa-shell-v33`. Deploy: unzip in Downloads, push, Actions green, NEW Lightsail deployment, hard-refresh. Keep `server/.env`.

# Telnexa v11.4.2 — ADFREE3 ad-free promo (push THIS, includes v11.4.1)

Promo code **ADFREE3** gives **3 days ad-free WITHOUT Premium**: ads/pre-roll/mid-roll/house ads are skipped while `ad_free_until` is in the future, but Premium features (premium channels, limits, background play, badge) are NOT granted. The code is seeded automatically on boot (idempotent, admin can disable/edit it in Admin → Promo codes) and Admin can create more ad-free codes (type “Ad-free days (no Premium)”, days/expiry/max uses). Users redeem in Profile → Premium and see “Ads OFF until …” status there. Auto-migrate (`users.ad_free_until`), no manual SQL, no new env vars. Admin UI/UX polish + Staff Files is now Drive-style (folder/PDF/TXT/CSV/Word/Excel/image/video icons, grid/list toggle, file search, first folder open). Announcement-ready copy: “Use code ADFREE3 in Profile for 3 days with no ads — free, no Premium needed!”

# Telnexa v11.4.1 — R2 free-tier guard (push THIS, includes v11.4.0)

**Notified before the R2 free tier ends** (10 GB storage, 1M Class A
ops/month, 10M Class B ops/month). Telnexa tracks its own usage —
storage bytes of images it uploads/moves to R2 (keyed, never
double-counted, cumulative), Class A writes, Class B reads (server +
batched browser image-load estimate) — ops reset monthly (UTC).
Admin → System health → **R2 free-tier guard**: usage bars with % and
projected limit date, alert thresholds (default 70/85/95%, editable),
**Check R2 usage now**. Crossing a threshold alerts the super admin
in-app + email (Brevo/SMTP if configured) + push (if configured),
once per threshold per month. **Hard guard default ON:** at 95% of
storage (editable) new R2 uploads pause and images fall back to
database storage with an Admin banner — site never breaks, R2 stays
free. Optional `CF_API_TOKEN` + `CF_ACCOUNT_ID` env adds real
Cloudflare totals via GraphQL analytics (daily check on the existing
background tick, quota-saver friendly); without them the card is
labelled "Telnexa-tracked estimate" (browser Class B is an estimate;
tracking starts v11.4.1, before R2 goes live). Auto-migrate (new
`r2_usage` table), no manual SQL, env OPTIONAL, SW
`telnexa-shell-v31`. Deploy: unzip in Downloads, push, Actions green,
NEW Lightsail deployment, hard-refresh. Keep `server/.env`. Honest
limits: real R2/Cloudflare API untested without credentials (parse +
failure paths unit-tested with fakes); see `R2-SETUP.md`.

# Telnexa v11.4.0 — R2 images-only + security + legal (push THIS, includes v11.3.2)

**Cloudflare R2 free IMAGE storage (optional):** logos, banners,
avatars, posters, offer/ad and staff images upload to R2 (10GB free)
and the database stores only the URL. **Videos never go to R2** —
YouTube/direct links only. Without R2 env, images keep working from
the database (fallback). Step-by-step: **`R2-SETUP.md`** (bucket
`telnexa-images`, public r2.dev/custom domain, Object Read & Write
token, exact `MEDIA_S3_*` env names, Lightsail new deployment).
Admin → System health: R2 status, **Test R2 upload**, and
**Move existing DB images to R2** (idempotent, interrupt-safe,
images only, count report).

**Security:** CSP (YouTube embeds/yt3/fonts/socket/API allowed,
frame-ancestors 'none'), HSTS, X-Frame-Options DENY, nosniff,
Referrer-Policy, Permissions-Policy (camera/mic self) on Vercel +
backend; rate limits (auth/PIN strict IP+account, general generous,
admin stricter, 429 JSON), PIN lockout 5 wrong = 15 min server-side,
JWT expiry + token-version revoke (password change / Log out
everywhere), password min 8 + common-password block, body limits,
image type/magic-byte/size validation, SSRF guard on user-URL fetches
(private/metadata IPs blocked), CORS tightened (CLIENT_ORIGIN +
this project's Vercel previews; blanket Amplify removed), new-device
login notice (in-app + email/push when configured), Profile
Security & sessions, Admin Security overview (failed logins,
lockouts, rate-limit hits, headers, R2, audit). `/.well-known/
security.txt`, robots.txt, X-Powered-By hidden, health secret-free.

**Legal:** `/terms`, `/privacy`, `/cookies` (plain English,
Telnexa-tailored: content rights/YouTube embeds, Premium/ads,
acceptable use, takedown, UK law), footer links, register
agree-checkbox (server-enforced), contact via `CONTACT_EMAIL` env
(placeholder shown until set). No manual SQL (auto-migrate as
before), R2/`CONTACT_EMAIL` env OPTIONAL, SW `telnexa-shell-v30`.
Deploy: unzip in Downloads, push, Actions green, NEW Lightsail
deployment, hard-refresh. Keep `server/.env`. Honest limits:
rate-limit/PIN-lockout/security-event counters are in-memory
(single Lightsail container; restart clears them); SSRF DNS check
cannot fully prevent DNS-rebinding TOCTOU; legal pages are a
plain-English starting point, not legal advice — set CONTACT_EMAIL
and have them reviewed before charging at scale.

# Telnexa v11.3.2 — Series Daily Flow (push THIS, includes v11.3.1)

Like real TV: numbered series air one episode per day at a fixed
daily slot (today Ep N, tomorrow Ep N+1, same time, Europe/London).
New/synced episodes join the queue in episode order and air the day
after the previous episode; missing numbers never leave a blank day;
after the finale the series reruns from Ep 1. Other shows fill the
rest of the day in the existing 24/7 rotation; channels with no
numbered series are unchanged. Guide shows "Ep N · Tomorrow Ep N+1",
yesterday's episode is in catch-up. Studio → Schedule: toggle
"📺 Series daily flow" (default ON) + series list with today's and
tomorrow's episode and slot time. No manual SQL, no new env vars,
SW `telnexa-shell-v29`. Deploy: unzip in Downloads, push, Actions
green, NEW Lightsail deployment, hard-refresh. Keep `server/.env`.

# Telnexa v11.3.1 — bell panel fix + background play (push THIS, includes v11.3.0)

Bell reminders panel no longer clips off the left edge on phone
(fixed inset 12px, max-width 100vw-24px; desktop right-aligned).
Background play (Premium): MediaSession metadata/artwork/play/pause/
stop/seek handlers registered even while paused, lock-screen position
state kept honest, play retries after lock/unlock, auto-resume on
return with LIVE resync, intentional lock-screen pause respected,
ads never claim the session, custom MP4/HLS auto picture-in-picture
on app switch, iPhone help card in Watch + Profile. Free still pauses
off-screen with the Premium upsell. Honest limit: iOS may still pause
YouTube embeds when the screen locks (Apple/YouTube rule); tap Play
on the lock screen, direct MP4/HLS works best. No manual SQL, no new
env vars, SW `telnexa-shell-v28`. Deploy: unzip in Downloads, push,
Actions green, NEW Lightsail deployment, hard-refresh. Keep
`server/.env`.

# Telnexa v11.3.0 — organised UI + PIN + episode sort (push THIS, includes v11.2.1)

From owner screenshots: checkboxes fixed to 20px with labels beside them
(Studio/Remote), theme dots round, floating buttons clear of content,
Jump back in removed, medium offer cards with Read more (broken images
hidden, duplicates de-duped on display), compact Store cards (logo, name,
CH number, Free/Premium badge, bell/share icons, + Add, i info modal),
organised Studio/Advertise/Profile/Admin/AI TEAM/Staff files/Ad
campaigns, admin top safe-area space, readable analytics charts.
PIN security: set in Profile (account password to set/change/remove),
required for Studio + Advertise, 30-min session unlock; first visit
prompts to set one. Reminders bell + /reminders page shows reminders,
announcements and offers past-to-now. Shows auto-organise by Ep /
Episode / E01 / S01E05 / Part number (Studio button + auto on add/sync).
PIN column auto-migrates — no manual SQL, no new env vars, SW
`telnexa-shell-v27`. Deploy: unzip in Downloads, push, Actions green,
NEW Lightsail deployment, hard-refresh. Keep `server/.env`.

# Telnexa v11.2.1 — pixel UI polish (push THIS, includes v11.2.0)

UI-only polish pass from a full route/size audit (phone 390, tablet
768/1024, laptop 1440, TV 1920; signed in + out): floating Search/AI/voice
buttons aligned and clear of content/footer (hidden on login/watch/remote
where they overlapped), TV pairing stack fits the viewport with the
fullscreen prompt above the controls, EPG channel column widened with
one-line names and badges inside programme blocks, admin sidebar nav
scrolls without the user foot overlapping, wider content on large screens,
profile selects/file inputs never off-screen on phones, equal-height
store cards, consistent button/pill/badge heights, scrollbars and focus.
Layer: `client/src/v1121.css` (loaded last). No manual SQL, no new env
vars, SW `telnexa-shell-v26`. Deploy: push, Actions green, NEW Lightsail
deployment, hard-refresh. Keep `server/.env`.

# Telnexa v11.2.0 — fixes + responsive audit (push THIS, includes v11.1.0)

Includes ALL v11.1.0 Advance UX (not yet pushed; live was 11.0.0) — push
v11.2.0 instead, never both. No Stripe setup change (temporary flow kept),
no manual SQL, no new required env vars, auto-migrate, SW `telnexa-shell-v25`.

- **AI TEAM reports are internal only:** approving a report/draft never
  publishes a homepage offer. Reports live in Admin → AI TEAM → Internal
  reports. Only an explicit "publish homepage offer" task can publish.
  Mistaken AI offers auto-hide on AI TEAM open (cleanup button too).
- **Manager role:** Manager preset = edit ALL channels (incl. owner
  channels), global settings + announcements without super-admin approval
  loop; roles/security/flags/billing/payroll stay super-admin. Role label
  shows Manager; face bypass expiry visible.
- **Studio tools (Settings tab):** duplicate preview + confirm-remove
  (never auto-delete), collage logo from auto-sync source avatars /
  uploads / URLs (channel + overlay logo), multi-source auto-sync clearly
  labelled, latest-first + skip Shorts/live/premieres defaults.
- **Announcement recipients:** "everyone" = every non-banned account,
  with total/eligible/excluded breakdown in the result.
- **Logo overlay:** small top-right 6% default for new channels.
- **Education** category selectable in Studio.
- **Responsive:** phone 390, tablet 768/1024, laptop 1440, TV 1920 audit
  layer (`client/src/v112.css`, loaded last).

Deploy: push to existing repo, wait Actions green, create a NEW Lightsail
deployment (does not auto-pull `:latest`), hard-refresh. Keep `server/.env`.

# Telnexa v11.1.0 — Advance UX surprise

Includes all v11.0.2. New: universal search (Ctrl/Cmd+K or /) across channels + actions with keyboard navigation, My List (save channels for later), Jump Back In home row (Continue Watching + My List), first-visit welcome tour (replay from search), offline/reconnect banner, polite PWA install card, focus-visible + reduced-motion accessibility. Every feature has an Admin → Global Settings → v11.1 Advance UX toggle. No manual SQL, no new env vars. Push, wait for Actions, create a NEW Lightsail deployment (Lightsail does not auto-pull), hard-refresh.

# Telnexa — your TV, your channels, your phone is the remote

A set-top-box style website. Design your own channels and shows, open the
player on any TV, and control it from your phone with a remote that looks
and feels like the real thing.

- **Frontend:** React (Vite) — deploy on **Vercel**
- **Backend:** Express + Node + Socket.IO (realtime) — deploy on **AWS Lightsail Containers** (London)
- **Database:** PostgreSQL on **Aiven Free**
- **Video:** YouTube player + optional YouTube search API


## v11.4.7 premium glass UI + rollback + Gemini media + series timing (31 Dec)

**Glass + ambience design (user-side only, Admin untouched):** layered
glass surfaces (blur+saturate, 1px light borders, inner highlight),
slow aurora ambience + vignette, one motion system — play pulsing ring,
like/bell pop+burst, share arrow slide, add-button fill/pop, primary
shine sweep, card lift/sheen, skeleton shimmer, reduced-motion safe.
All new CSS scoped under `html[data-design="glass"]`
(`client/src/v1147-glass.css`). **Rollback:** Admin → Global settings →
Design: New Glass / Classic (rollback) — one click, confirm dialog,
applies live site-wide via public config/socket, no redeploy. Default
after deploy = New Glass. Telnexa logo border/box removed everywhere
(header, login, footer, boot splash, TV, admin brand). Live-TV arrow
hints moved to the top-right corner (small, faded) and the show-info
banner sits above bottom controls — no more overlap.

**Gemini = media AI, Groq/builtin = text AI:** logo/banner/poster
generation routes to Gemini (`GEMINI_IMAGE_MODEL`, default
`gemini-3.1-flash-lite-image`) via logo-maker + `POST /api/ai/image`,
cached/rate-limited/size-capped, graceful SVG/collage fallback.
Honest note: Gemini image output is NOT on the free tier (paid key
needed, ~US$0.02–0.04/image) — see `GEMINI-SETUP.md`. Health flag
`geminiImageConfigured`.

**Series + fixed daily timing (serial channels only):** stronger title
parsing (ranges Ep 1778-1780, Hindi एपिसोड/भाग/अध्याय, dates and noise
words stripped) so episodes group into their series; auto-sync joins
new episodes automatically. Each series airs one episode per day at a
fixed slot (scheduleTime respected, else deterministic evening slot,
collisions avoided), same time daily, Guide badge shows
"Daily HH:MM". Movie and song/music channels are excluded — rotation
untouched, no forced slots/grouping.

## v11.0.2 — UI-perfect audit fix (includes v11.0.1 hero fix; push this one)

Audit fixes in `client/src/ui-v1102.css` (loaded last): TV controls fit
390px (icon-only Home/Fullscreen/Info under 480px), hero collage contained
with no bleed/clip, Store shows one state only (error with real Retry, or
empty, or grid), topbar Login dark-on-cyan contrast, balanced desktop nav,
22px+ theme dots, 44px nav tap targets, richer standard login gates
(Guide/Remote/Studio/Profile/phone TV), Advertise hero right panel with
equal stat cards and consistent text icons, filled login left panel with
mobile form higher, equal mobile hero CTAs/chips, aligned footer, full-width
store search, one eyebrow/heading rhythm. SW cache `telnexa-shell-v23`.
No manual SQL, no new env vars.

## v11.0.1 FINAL — UI/UX polish, custom-domain ready, background play visible

Complete final polish pass (no new feature scope): every screen checked
desktop 1440/1920, tablet 768, mobile 390, landscape and TV — alignment,
spacing, typography, contrast, buttons/icons/logo, overflow, truncation,
z-index, floating bars and safe-area fixed in a final design-token layer
(`client/src/ui-v11.css`, deep-teal Telnexa identity). Live-visitor fixes:
home hero artwork no longer overlaps the intro, proper phone-remote icon
(was an empty box), always-on premium footer, signed-out Store browses
public channels with no pink "Login required" banner, advertise/login
pills clear of the edge, login heading clear of the card with the card
above the fold and readable placeholders. Real 404 page, skip link,
44px tap targets, focus rings, reduced-motion support. SEO/PWA:
robots.txt, sitemap.xml, canonical/OG/Twitter/JSON-LD, manifest — no
domain hardcoded; see **CUSTOM-DOMAIN.md** for Vercel + Lightsail custom
domain steps (`CLIENT_ORIGIN`, `APP_URL`, `PUBLIC_API_URL`, `VITE_API_URL`).
Background play is now visible: "Background Play ON / · Premium" pill in
the mobile player, Profile test button + step-by-step lock-screen test,
lock-screen Media Session show title, and a "Played in background …"
toast on return (Free gets the Premium upsell; iOS may stop YouTube
embeds — direct MP4/HLS works best). Service worker cache
telnexa-shell-v23. No manual SQL, no new required env vars. Deploy:
push (frontend auto-deploys), then a **new Lightsail deployment** for the
backend and check `/api/health` reports 11.0.2.

## v10.11.2 — blank-screen fix

Root cause: the TV pre-roll/ping/cursor state was declared in the Nav
component but used in TvScreen, so opening /tv crashed React to a blank
dark screen. State moved into TvScreen, plus a global ErrorBoundary
(Reload / Clear cache & reload / Home), boot-skeleton 12s timeout with
clear-cache, TV connecting/error/empty states with buttons, auth loading
8s timeout (only 401 clears the token), ad-gate loading placeholder with
8s timeout, null-data guards, and service-worker update reload-once
(cache telnexa-shell-v20). No manual SQL, no new env vars.

## How it works

| Screen | Address | What it does |
|---|---|---|
| TV player | `/tv` | Locked full-screen player. On the TV you can **only** change volume, change channel, or tap ⌂ Home. No play/pause, no seeking, no video-site buttons. |
| Phone remote | `/remote` | A realistic physical-style remote: power/mute, guide, back, D-pad, VOL/CH rockers, play/pause, multi-digit number pad (type 102 for channel 102). Everything is controlled from here. |
| Studio | `/studio` | Create/edit/delete channels and shows, share channels with a code, manage members and roles. |
| EPG guide | `/guide` | Advanced guide: EPG grid (desktop/TV) + organised cards (mobile), past 7 days catch-up, today live, tomorrow planned. |
| Personal watch | `/watch` | Catch-up / personal playback in Telnexa's own player — never disturbs the paired TV. |
| Channel store | `/store` | Browse public channels and add them view-only to your account. |

Multiple phones logged into the same account — or different people you give
access to — can control the same TV at the same time. Edits to a shared
channel appear live on everyone else's screen.

**TV keys:** ↑/↓ channel · ←/→ volume · Backspace / B previous channel · Esc exits fullscreen · **F / Enter fullscreen**.
The on-screen TV controls and channel banner auto-hide after a few seconds.


## v10.11.2 — AI Employees (Admin → AI TEAM)

Includes all of v10.10.0 — push this one instead. No manual SQL, no new
required env vars. SW cache `telnexa-shell-v20`. After pushing, create a
**new Lightsail deployment** (Lightsail does not auto-pull `:latest`);
the Vercel frontend updates first, so do the backend deployment straight
after or the AI TEAM panel will 404 against the old backend.

- **8 AI employees** operate Telnexa: Operations Manager (briefing,
  routing, approval summary), Content Manager (channel health, gaps,
  duplicates, broken shows, title proposals), YouTube Discovery (legal
  proposals only), Creative & Thumbnail (banner/offer/trailer drafts),
  Instagram & Social (captions, reel scripts, 7-day calendar — drafts
  only, never auto-posts), Ads Manager (pacing, CTR/CPM/skip, fraud
  flags, moderation), Support & Moderation (triage, reply drafts,
  flags), Revenue & System Watch (premium, churn risk, promo usage,
  health/DB/version alerts).
- **Editable profiles:** name, role, avatar colour, on-duty, shift
  (always or London hours), autonomy (Suggest / Approval / Auto-safe),
  permission scopes, tasks, activity and performance from real records.
- **Give-task box** in English or Hinglish — assign to the Operations
  Manager (auto-routes) or a specific employee. Lifecycle:
  queued → working → waiting/done/failed. Reports use real Telnexa
  data; empty data is said plainly, never invented.
- **Guardrails:** major actions (publish, post, send, delete, ban,
  refund, price change, approve ad) ALWAYS wait in the Approval Inbox,
  whatever the autonomy. Safe auto work is report/draft/flag only.
  Approved items execute exactly where a safe payload exists (offer
  publish, duplicate delete, ban, refund flag, price, message);
  otherwise they are marked approved-manual with where to do it.
  Social posting stays draft/manual — no Instagram account is
  connected inside Telnexa. Every action/decision is audited.
- **AI brain optional:** existing `GROQ_API_KEY` / `GEMINI_API_KEY` /
  `OPENAI_API_KEY` only polish report summaries; built-in fallback
  works with no key. YouTube live discovery needs `YOUTUBE_API_KEY`.
- **DB-saver friendly:** daily Operations briefing piggybacks on
  admin-open and the existing 5-minute admin jobs tick — no new
  polling. Global Settings → AI Employees toggles + briefing hour.
  Staff permissions: `ai_team.view` / `ai_team.manage` /
  `ai_team.approve` (super admin has all; Manager preset excludes
  approve). New collections auto-migrate in memory + Postgres.

## v10.10.0 — Advanced remote access + strong ads

Includes all of v10.9.2 — push this one instead. No manual SQL, no new
required env vars. SW cache `telnexa-shell-v17`. After pushing, create a
**new Lightsail deployment** (Lightsail does not auto-pull `:latest`);
the Vercel frontend updates first, so do the backend deployment straight
after or new panels will 404 against the old backend.

### Remote audit (what was weak before v10.10)
- Pairing code was static forever, claim attempts were not rate-limited,
  and Postgres TV updates never persisted a new pairing code.
- Guest PIN access had no per-guest permissions, no link/QR, no activity
  log; only one owner-lock existed (no kids/party/approve modes).
- No device list, online/last-seen, rename/revoke, session expiry,
  multi-TV send, scenes, find-my-TV, touchpad/cursor, health, or audit.

### Advanced remote (Remote page → Advanced remote)
- **Device manager:** paired TVs + remote phones with online dot, last
  seen, session expiry; rename TV (Living Room/Bedroom), revoke one
  device, revoke all (also rotates pairing code).
- **Permissions per person/guest:** change channel / volume only /
  guide only / play-pause / no premium channels / kids-safe only, with
  1 hour / tonight / 7 days expiry, guest link + QR (`/remote?guest=CODE`),
  grants list + revoke, guest activity in the audit log.
- **Lock modes:** owner only, kids lock (PIN to unlock, rate-limited),
  party mode (guests channel+volume only), approve-request (guest asks,
  owner approves/denies in-app + push).
- **Multi-TV:** switcher, send channel to a specific TV, all-TVs sync.
- **Scenes:** Movie Night / Kids Time / News Morning one tap
  (channel category + exact volume + quality + subtitle note + lights
  placeholder), custom scenes, daily scheduled scenes (London time,
  rides the existing background tick — no extra DB polling).
- **Find my TV:** big flashing code on TV + optional sound, TV pings
  back, phone vibrates. **Touchpad:** swipe channel/volume, air-mouse
  cursor pad for guide navigation, type from phone to TV search.
- **Remote health:** live latency ms, quality label, last ack time,
  reconnect status. **Security:** pairing code rotates after every
  successful claim, claim/guest/kids-PIN attempts rate-limited with
  suspicious-attempt alerts to the owner, full audit log
  (who changed what, when). Global Settings toggles under
  Admin → Global Settings → v10.10; staff permission `remote.manage`.
- Locked TV rules, exact integer volume and unified live sync unchanged.
  Honest limits: lights is a placeholder toast (no smart-home link yet);
  phone vibration/sound depend on browser/PWA support; online presence
  is socket-based on the single backend instance.

### Strong ads (extra real)
- **Lifecycle:** draft → pending_payment → pending_approval → active →
  paused/completed/rejected, with illegal transitions blocked, owner
  pause/resume, auto-complete on end date or booked views reached.
- **Budget pacing:** daily budget £ and/or daily view cap, even pacing
  through the day; start/end scheduling enforced at serve time.
- **Viewable impressions only:** counted after the player is visible
  for 2s+, matched to a one-time serve token; skip/complete/click
  tracked separately. **Click-fraud protection:** one counted click
  per user/device per ad per hour, impression dedupe, event rate limit.
- **Targeting:** category, channel, audience, placement, daypart
  (morning/afternoon/evening/night, London time), per-user frequency cap.
- **A/B creatives:** optional Creative B, split delivery, auto winner
  by CTR after 100 viewable views each. House-ad fallback by priority.
- **Creative validation:** https/data media, 5MB upload cap, bumper
  ≤6s, skippable ≤60s, TV aspect-ratio check, broken-link HEAD check.
- **Advertiser dashboard:** viewable views, clicks, CTR, effective CPM,
  skip rate, view-through rate, spent/remaining, per-day chart, A/B
  results, CSV export, printable invoice/receipt page.
- **Admin moderation queue:** waiting campaigns first, approve/pause/
  reject with reason (advertiser notified), refund/credit-note flag
  with amount + reason. Low-budget (90%) and ending-soon notifications.
- **Pre-roll sequencing:** any video (TV, mobile live, catch-up, watch)
  starts only after the ad completes — or after Skip (5s, skippable
  format). Main video does not load/play behind the ad, no audio
  overlap, "Your video will start after ad · Ns" countdown shown, then
  playback auto-starts at the live edge (live) or resume point
  (catch-up). Premium ad-free starts instantly. Mid-roll pauses the
  main video and resumes after.
- **Payments hardened:** Stripe webhook event dedupe + checkout-session
  idempotence, so retries/return-URL confirms never double-activate.

## v10.9.2 — Admin ad-payment bypass + Stripe setup helper

Includes all of v10.9.1 — push this one instead. No manual SQL. SW cache
`telnexa-shell-v16`.

- **Admin bypass:** Admin → Ad campaigns → **Bypass payment & activate**
  on a pending-payment ad (super admin / `ads.manage` only; non-admin
  gets 403). Marks `paid_bypass`, £0 paid with the bypassed amount
  recorded, audit-logged, advertiser notified (push + in-app). Admins
  also see the same button on their own ads in My ads.
- **Stripe setup helper:** Admin → Ad campaigns shows a Stripe card and
  System health shows a Stripe row: configured or not, test/live mode
  (from key prefix, key never shown), exact env names —
  `STRIPE_SECRET_KEY` (ads + premium), `STRIPE_PRICE_ID` (premium),
  `STRIPE_WEBHOOK_SECRET` (optional) — plus copyable webhook URLs
  (`/api/ads/webhook`, `/api/premium/webhook`). Add env on Lightsail,
  then create a new deployment. Premium grant/revoke already existed
  (Admin → Premium & billing).

## v10.9.1 — Advertise landing page

Includes all of v10.9.0 — push this one instead. No manual SQL, no new
env vars. SW cache `telnexa-shell-v15`.

- `/advertise` is now a proper premium landing page for everyone:
  animated hero banner (`advertise-hero.mp4`/`.jpg`), headline, live
  rates from Global Settings (fallback £5/1,000 views, £10/day),
  How it works (Apply → Pay → Auto live), Starter/Growth/Big Screen
  packages, ad formats (skippable pre-roll, 6s bumper, homepage offer,
  targeting), FAQ and login/apply CTAs. Logged-in users get the full
  apply form + My ads dashboard below the hero; choosing a package
  pre-fills impressions/days. Desktop wide, mobile stacked.

## v10.9.0 — Cricket, takeover, trailer, ads, background play

Includes all of v10.8.0 — push this one instead. **No manual SQL**
(new tables auto-migrate), **no new required env vars**. SW cache
`telnexa-shell-v14`. Optional: existing `STRIPE_SECRET_KEY` for ad
payments (dynamic amount, no price id needed for ads), optional
licensed `CRICKET_API_URL` + `CRICKET_API_KEY` (manual score update
always free; no pirated streams/scraping).

- **Cricket Live Companion:** Admin → Cricket live (permission
  `cricket.manage`) add match + quick score/ball update; score card
  home/guide, fan reactions realtime, follow = lock-screen media
  controls score (Media Session) + big-moment notifications. True
  iOS Live Activities need a native app.
- **Birthday/Festival Takeover:** Studio schedule themed fullscreen
  animated greeting (confetti CSS), photo/message/window, preview by
  scheduling, dismiss/snooze; all-users needs `takeover.manage`.
- **Channel Trailer:** Studio settings one-tap 15s animated preview,
  WebM download where MediaRecorder supported, WhatsApp share.
- **Catch-up timeline previews:** hover/drag seek bar thumbnail +
  time bubble (YouTube thumbnail variants / poster fallback). Live
  stays locked, no seek.
- **Ad system:** `/advertise` apply (business/contact/media upload
  or link/CTA/targeting/dates/impressions-days, price from Global
  Settings rates), Stripe Checkout dynamic amount, webhook/confirm
  re-verifies payment; verified pay auto-activates (or approval if
  admin toggle on), unpaid never plays/fake-paid. Pre-roll + mid-roll
  (catch-up halfway; live channel start via mobile player), frequency
  cap, impression/click/skip tracking, advertiser dashboard, Admin
  → Ad campaigns (`ads.manage`) pause/reject/refund-flag, house ads
  from homepage offers fallback. **Skip Ad after 5s** like YouTube,
  6s non-skippable bumper option, premium ad-free default, mute/CTA/
  why-this-ad/progress.
- **Background play Premium only:** Media Session metadata/controls;
  premium keeps playing screen-off/backgrounded as far as browser/PWA
  allows (HTML5 best, YouTube iframe best-effort, iOS may stop);
  free pauses with Premium upsell; PiP premium; Profile toggle.
- **Live TV info box:** click/tap TV or mobile live screen (or Info
  button / remote INFO) shows channel logo/number/name/now-next/
  times/progress/LIVE for 5s, click again hides; never unlocks
  pause/seek/YouTube controls.
- Global Settings v10.9 toggles + ad rates/cap/skip seconds;
  per-employee permissions ads/cricket/takeover.

## v10.8.0 — Telnexa rebrand

Includes all of v10.7.0 — push this one instead.
**No manual SQL, no new env vars.** Service-worker cache
`telnexa-shell-v13` (old caches deleted on activate).

- SetupBox is now **Telnexa** everywhere user-facing: topbar
  (icon + wordmark), login/boot logo, home/guide/remote/studio/admin/
  profile/TV idle/screensaver, page title/meta/OG/Twitter, PWA
  manifest name/short_name + icons, favicon, emails, push
  notifications, share pages, CSV download names, Telnexa AI labels.
- Brand assets in `client/public/`: `telnexa-logo.png` (2048x1024),
  `telnexa-icon.png` (1024), generated `icon-192/512.png`,
  `icons/maskable-192/512.png`, `apple-touch-icon.png`,
  `favicon.ico`, `og-image.png` (1200x630).
- Global Settings: default site name Telnexa. A stored name of
  exactly `SetupBox` (the old default) displays/migrates as Telnexa;
  an admin-customised name is respected. Same for the exact old
  default maintenance message.
- Kept internal identifiers (changing them would break deploy/data,
  rename later only with a migration): GitHub repo
  `pateldhruvin23/setupbox`, GHCR image `setupbox-server`, Lightsail
  service/container `setupbox-server` + its domain, Vercel
  `setupbox-eight.vercel.app`, Render `setupbox-api` /
  `setupbox-2xzt.onrender.com`, Aiven `setupbox-db`, Android package
  `app.setupbox.twa`, package names `set-top-box*`, folder
  `set-top-box/`, DB tables/columns, `stb_*` localStorage keys,
  `MEDIA_S3_PREFIX=setupbox/` default (existing objects), demo
  picsum seeds, backup filenames in docs.
- Optional: update `EMAIL_FROM` display name to
  `Telnexa <verified-sender>` in Lightsail env (new deployment) —
  emails already say Telnexa in subject/body; sender name comes
  from that env value.

## v10.7.0 — Desktop web UI fix

Includes all of v10.6.1 — push this one instead.
**No manual SQL, no new env vars.**

- Desktop (>=1024px) layout fixed after v10.6 left it narrow and tall:
  wide 1560px shell, slim topbar, slim welcome banner, compact
  cinematic home hero (~420px) with rows above the fold, 16:9 channel
  cards 5 across, Guide EPG grid as the desktop primary with compact
  On-now cards, two-column Studio, remote + side panel, wide white
  admin, balanced login/search/store/profile, smaller floating
  AI/voice buttons.
- Mobile (<=768px), loading skeletons and all features unchanged;
  WhatsApp OTP stays removed.

## v10.6.1 — Current free AI model defaults

Includes all of v10.6.0 UI Polish — push this one instead.
**No manual SQL, no new env vars.**

- Default `GEMINI_MODEL` is now `gemini-3.8-flash` (current free-tier
  Flash, `generateContent` endpoint) and default `GROQ_MODEL` is now
  `openai/gpt-oss-120b` (current Groq free model), replacing the
  retired `gemini-2.0-flash` / `llama-3.3-70b-versatile` defaults.
- Both stay optional and overridable: set only `GEMINI_API_KEY`
  and/or `GROQ_API_KEY` on the server to use the defaults, or set
  `GEMINI_MODEL` / `GROQ_MODEL` to pin another model. If you already
  set the old model names in your host env, update or remove them.
- `/api/health` reports the active provider + model (never the key);
  no key / failure / rate-limit still falls back to built-in AI.

## v10.6.0 — UI Polish + Loading Skeletons

Includes all previous versions (WhatsApp OTP stays removed) — push
this one instead. **No manual SQL, no new env vars.**

- **Instant boot skeleton:** inline critical CSS/HTML in
  `index.html` shows the Telnexa logo, hero/poster/card shimmer on
  first paint before the JS bundle loads — no blank white screen.
  Slow-load message + Retry after a delay; reduced-motion turns
  shimmer off. Cached user/guide content shows instantly, then
  refreshes; auth check shows a layout skeleton instead of flashing
  the wrong login state.
- **Home/channel cards:** Now Playing hero, Continue / Live Now /
  For You / Premium / Offers rows, poster cards with logo, LIVE,
  now/next, progress and favourite; hover preview on desktop.
- **Guide/Remote/TV:** cleaner sticky guide tools, category colours,
  mobile bottom sheet; bigger premium remote buttons/rockers; TV OSD
  channel banner with clock, next show and volume bar (locked TV
  rules unchanged).
- **Mobile/Studio/Login/Search:** safe-area bottom nav, swipe rows,
  pull-to-refresh, mini-player above nav; Studio Shows/AI/Schedule/
  Settings tabs with create steps; split poster login; new `/search`
  with voice (where supported), recent searches, category chips and
  instant results.
- **Consistency/animations/admin/profile/accessibility:** shared
  design tokens, page/card/banner/sheet transitions, white admin
  tables become cards on phones, clean Premium benefits, text-size
  and high-contrast options, visible focus and keyboard/TV basics.
- Skeleton/empty states across home, login, guide, studio, store,
  search, profile/premium and admin. Permissions, premium gates,
  live-lock, exact volume and white admin are unchanged.

## v10.5.0 — Smart AI Channel

Includes all previous versions (WhatsApp OTP stays removed) — push
this one instead. **No manual SQL, no new required env vars.**

- **Real AI brain (pick 1):** optional free `GEMINI_API_KEY`
  (Google AI Studio) and/or `GROQ_API_KEY` (Groq console), models via
  `GEMINI_MODEL` (default `gemini-3.8-flash`) /
  `GROQ_MODEL` (default `openai/gpt-oss-120b`), server-only, 7s timeout
  (`AI_TIMEOUT_MS`), JSON plan: audience, language mix,
  categories/dayparts queries, names, description, tags, Premium
  suggestion from an English/Hinglish idea. No key / failure /
  rate-limit → built-in rule AI full fallback. Health shows provider
  configured, never the key.
- **Smart scoring (2):** views/likes/duration/freshness/channel
  quality/relevance, clickbait/Shorts/live penalties; score + reason
  in preview, threshold filter.
- **Series order (3):** episode/season/part detection, grouping,
  correct order, near-duplicate dedupe, rotation respects sequence.
- **Logo + banner maker (5):** 6 premium SVG styles, re-roll,
  download, logo-overlay style applied. No image API needed.
- **Name writer (6):** 5 name options, tagline, description, tags.
- **Auto-refresh (11):** weekly per AI channel, approve or full-auto,
  replaces low-score shows, adds fresh scored shows, history + undo,
  owner notified, runs in the existing DB-saver job (quota-aware).
- **Premium builder (15):** AI premium/free suggestion with price/days
  and free-preview shows; non-premium viewers see only preview shows,
  rest locked server-side. Apply on create or from Studio.
- Global Settings toggles per feature. Frontend shows a plain
  "backend updating — new Lightsail deployment" message if the new
  endpoints 404 during frontend/backend version skew.

## v10.4.1 — WhatsApp OTP removed

WhatsApp OTP login (added in v10.4.0) has been removed completely:
no WhatsApp tab, profile phone verify, WhatsApp password reset,
gateway/Meta provider, admin toggle/audit, or `WA_OTP_*`/`WHATSAPP_*`
env vars. Email + password login/register/reset is the only auth
path, unchanged. No manual SQL: any `users.phone` columns / OTP
tables created by v10.4.0 are left in place harmlessly (not dropped,
no longer read or written). No gateway service is needed — delete
any `setupbox-wa-gateway` Lightsail service/repo if created.

## v10.3.1 — Lightsail image via GitHub Actions (no local Docker)

**No manual SQL, no new required environment variables.** Includes all
of v10.3 — push this one instead. Full step-by-step: **`aws/README.md`**
(Step 0 + Step 4 Option A).

- New `.github/workflows/docker-image.yml`: on push to `main` touching
  `server/**` (or manual **Run workflow**), GitHub Actions builds
  `server/Dockerfile` (`linux/amd64`) and publishes
  `ghcr.io/pateldhruvin23/setupbox-server:latest` (+ `:sha-<commit>`)
  to GitHub Container Registry with the built-in `GITHUB_TOKEN`
  (`packages: write`). No Docker, AWS CLI or AWS access keys on your
  Mac. The keep-alive workflow is untouched.
- **After the first green run, make the package public once:** GitHub
  profile → Packages → `setupbox-server` → Package settings → Change
  visibility → Public. First publish can default to private/inherit
  repo visibility; Lightsail cannot pull a private image.
- Lightsail service `setupbox-server` (Micro ×1, London) then deploys
  that public image: Deployments → Create deployment → Specify a
  custom deployment → container `setupbox-server`, image
  `ghcr.io/pateldhruvin23/setupbox-server:latest`, port 4000 HTTP,
  public endpoint container `setupbox-server` port 4000, health check
  `/api/ping`, env vars in the console only
  (`PUBLIC_API_URL=https://setupbox-server.yfjtr8xpwn01j.eu-west-2.cs.amazonlightsail.com`).
- **Public image = public code.** Safe because no secrets are in the
  image (`.env` excluded, never copied); secrets stay console env vars.
- New version later: push → Actions publishes new `:latest` → create a
  **new Lightsail deployment** with the same image name to pull it
  (Lightsail does not auto-pull `:latest`).

## v10.3 — AWS-ready (settings.aws.com/projects)

**No manual SQL, no new required environment variables.** Includes all
of v10.2 — push this one instead. Full step-by-step: **`aws/README.md`**.

- Backend container: `server/Dockerfile` (Node 22 slim, non-root,
  healthcheck `/api/ping`, `PORT` env) for Lightsail Containers / ECS
  Express Mode / Fargate. **App Runner is closed to new customers**
  (30 Apr 2026), so a new AWS project should not plan on it;
  `aws/apprunner.yaml` is kept for existing App Runner accounts.
- Frontend: `amplify.yml` for AWS Amplify Hosting from this GitHub repo
  (set `VITE_API_URL` in the Amplify console; add the SPA rewrite
  `/<*>` -> `/index.html` type 404-200 in App settings).
- Database: keep the external free database (Aiven/Neon) via
  `DATABASE_URL` — simplest and $0. RDS/Aurora options and honest costs
  are in `aws/README.md`.
- Media: optional S3/R2 object storage (`MEDIA_S3_*`). When configured,
  uploads go to the bucket and the DB stores only the link; when not,
  behaviour is unchanged.
- CORS allows `*.amplifyapp.com` branch previews; `/api/health` reports
  `hosting` and `mediaStorage`.
- Costs: new AWS Free Plan = $100 credits (+$100 activities), 6 months,
  no billing while on it; spend limits are Paid Plan only (min $20).
  After credits, Lightsail Micro + Amplify + external DB ≈ $10/month.
  Rollback to Render/Vercel is documented and still works.
- Socket.IO: run one backend instance (see aws/README.md).

## v10.2 — EMERGENCY: Neon quota exceeded + DB quota-saver

**No manual SQL, no new required environment variables.** Includes all
of v10.1 — push this one instead.

### If Render logs say "Your account or project has exceeded the quota"

That is **Neon**, not Render and not your code crashing on its own: the
free Neon project used up a monthly quota and Neon suspended compute.
**Your data is not deleted** — the database just refuses connections
until the quota resets or you upgrade.

1. Open the **Neon console** → your project → **Usage / Billing** and
   see which quota is exhausted (compute, storage, or egress).
2. **Fastest fix:** upgrade the project to the **Launch** plan — compute
   unsuspends immediately and Telnexa recovers on its own (v10.2 probes
   in the background, no restart/redeploy needed). While upgraded, take
   a backup: `pg_dump "$DATABASE_URL" > setupbox-backup.sql`.
3. **Free fix:** wait for the **monthly quota reset** (Neon console shows
   the reset date). Telnexa stays in maintenance mode until then and
   recovers automatically.
4. Downgrading back to Free later gives a fresh free allowance, but the
   same burn rate would exhaust it again — saver mode (below) is what
   prevents a repeat.

### Why it happened (honest free-tier maths)

Neon free = **100 CU-hours/month/project, 1GB storage, 5GB egress**.
100 CU-hours ≈ **400 hours at the 0.25 CU minimum** — a database kept
awake 24/7 exhausts compute in about **17 days**. Before v10.2 the
server queried the DB every 20 seconds (schedule tick), auto-sync ran
every 15 minutes, every viewer heartbeat was a DB write, presence beats
looked up the user row every minute, and uploaded images (data URLs in
DB rows) were re-downloaded inside every channel/guide/store list —
so Neon never scaled to zero, and storage/egress burned too. The old
boot sequence also only listened *after* DB init, so a quota suspension
crash-looped the whole server, even `/api/ping`.

### What saver mode does (`DB_SAVER=1`, default on)

- **Never crash-loops:** HTTP server listens first; DB init runs in the
  background with backoff probing (30s → 10min cap). While degraded,
  `/api/ping` + `/api/health` answer (`degraded:true`, `db.state`),
  other APIs return friendly `503 {code:'db_quota'}`, and the app shows
  a "Database limit reached" maintenance screen that auto-reloads on
  recovery. No restart needed when the DB returns.
- **Compute:** one in-memory job scheduler — timers check due-times in
  memory and touch the DB only when work is due. Schedule tick does DB
  work only while someone is connected or in a 15-minute idle window;
  YouTube auto-sync hourly by default (`YT_SYNC_MINUTES` still wins);
  AI top-ups 6-hourly; link checks daily; admin jobs 5-minute cadence;
  optional quiet hours `DB_SAVER_QUIET=2-6` (London time). Analytics
  heartbeats aggregate in memory and flush every 5 minutes (counts and
  watch-seconds preserved). Presence beats are JWT-only, every 5
  minutes, no DB lookup. Staff last-active writes throttled to 30 min.
  pg pool max **3**, idle connections close after **10s** so Neon can
  scale to zero after ~5 idle minutes. `/api/ping` stays DB-free.
- **Egress/storage:** uploaded media no longer rides inside list
  payloads. Channel logos/overlays, avatars, posters, banner/offer
  media, chat attachments and staff files are served from cached
  `/api/media/...` references (ETag + immutable cache + range support;
  staff media links are signed). Images are compressed in the browser
  before upload (max dimension, target <300KB); saver upload caps:
  images/GIF 1MB, video/documents 2MB, logo/avatar/poster 300KB —
  links are unlimited. **Admin → System health → Database quota-saver**
  shows DB state, last query, job schedule, storage report (table
  sizes + biggest data-URL fields) and a retention cleanup button
  (also weekly automatic: analytics 90d, audit 180d, announcements
  90d, chat attachments stripped after 90d).
- Trade-offs in saver mode: when nobody is connected, reminders and
  scheduled announcements are checked in 15-minute windows, so a push
  can arrive late; auto-sync finds new uploads within ~1 hour instead
  of 15 minutes. Set `DB_SAVER=0` on Render to restore old cadences
  (only sensible on a paid Neon plan).



### Moving to a better long-term free database: Aiven Free PostgreSQL

Recommended: **Aiven Free PostgreSQL** — 1 CPU / 1GB RAM / 1GB disk,
free indefinitely (not a trial), `max_connections` 20, no connection
pooler. Unlike Neon free there is no monthly compute quota to exhaust,
so the quota-suspension incident cannot repeat the same way. Telnexa
v10.2 is Aiven-ready: `DATABASE_URL` with Aiven's `sslmode=require` URI
works as-is (SSL auto-enabled, pool max 3 in saver mode / 5 otherwise),
and optional `DATABASE_CA_CERT` (PEM text from the Aiven console)
enables full TLS verification. Never paste the real URI or CA into
chat/GitHub — only into Render environment variables.

**Important order:** a quota-suspended Neon database **cannot be
exported** (`pg_dump` will be refused) until you upgrade Neon or the
monthly quota resets. So: **export first, then import** — do not delete
or abandon the Neon project before the dump exists.

Migration (placeholders — use your own URIs from Neon/Aiven consoles):

```bash
# 1. Export from Neon (only works once Neon compute is unsuspended:
#    after upgrading to Launch, or after the monthly reset)
pg_dump "postgresql://USER:PASSWORD@NEON_HOST/DBNAME?sslmode=require" \
  --format=custom --no-owner --no-privileges -f setupbox-backup.dump

# 2. Create a free PostgreSQL service in Aiven, copy its service URI,
#    then import into it
pg_restore --dbname "postgresql://USER:PASSWORD@AIVEN_HOST:PORT/defaultdb?sslmode=require" \
  --no-owner --no-privileges --clean --if-exists setupbox-backup.dump

# 3. On Render, set DATABASE_URL to the Aiven service URI
#    (optionally DATABASE_CA_CERT to Aiven's CA PEM), redeploy,
#    then check /api/health shows degraded:false and log in.
```

**Fresh-start option:** skip migration entirely — point `DATABASE_URL`
at a brand-new Aiven database and Telnexa auto-creates the full schema
on boot (no manual SQL). Register with an email listed in
`ADMIN_EMAILS` to become super admin. You lose existing
users/channels/history, so only choose this if starting clean is fine.

**Supabase alternative:** free Postgres with 500MB database, but free
projects **pause after ~1 week of inactivity** and need a manual
unpause in the dashboard — a worse fit for an always-on TV service
than Aiven. Keep saver mode on either way: it also protects Aiven's
1GB disk and 20-connection limit.


## v10.1 — AI what-to-watch, subtitles, health, best time, titles, link checker, playlist channels, staff scheduler

**No manual SQL** (auto-migrates: show subtitle columns, AI link-check
reports, title-fixer batches). **No new required environment
variables.** Built-in Telnexa AI, no AI key required; the optional
`OPENAI_API_KEY` polish from v10 still applies. Every feature below
has an on/off switch in **Admin → Global Settings** (server-enforced).

- **AI "what to watch" chat** (home panel + floating **AI picks**
  button) — ask in English or Hinglish: "something light for family
  tonight", "bachon ke liye cartoon", "devotional morning". Picks come
  from your line-up first, then the Store, each with a reason and
  **Watch live / Catch up / Send to TV** (Add channel for Store
  picks). Follow-ups refine: "shorter", "gujarati only", "not
  comedy". Time-of-day aware (morning devotional/news, evening
  family/movies, late night light).
- **AI subtitles translate** — language picker (Off / English /
  Hindi / Gujarati) in the mobile player + catch-up and as a
  **Profile** default. Shows with a subtitle file/link (Studio →
  channel → **AI tools → Subtitles**, `.vtt`/`.srt` upload or https
  link, custom MP4/HLS included) get translated **overlay captions
  in the Telnexa UI**, translated by a free keyless endpoint with
  caching, optional `TRANSLATE_API_URL` (LibreTranslate-compatible)
  or `OPENAI_API_KEY`, and an honest fallback message if translation
  is unavailable. **Honest limit:** for YouTube videos, YouTube owns
  the caption track — Telnexa asks the player for your chosen
  language (`cc_load_policy` + track language) but availability and
  auto-translate quality are YouTube's; the guaranteed translated
  overlay applies to custom sources / subtitle files.
- **AI channel health score** (Studio → AI tools → Health) — 0–100
  with breakdown: logo, description, show count, repeats,
  broken/duplicate shows, schedule gaps, stale content,
  category/tags, logo overlay. One-tap fixes: AI description +
  category, generated logo, enable 24/7, logo overlay on, dedupe.
  Admin → Channels shows every channel's health, worst first.
- **AI best-time poster** (Studio → AI tools → Best time) — viewing-
  by-hour chart from watch analytics (plays/heartbeats per
  channel, category fallback), best times per show type, one tap to
  pin them into 24/7 programming. Little data = clear **"learning"**
  label with category daypart defaults.
- **AI title fixer** (Studio → AI tools → Title fixer) — bulk
  preview of cleaned titles: clickbait caps, emoji spam, hashtags
  and bracket clutter removed, spacing fixed, episode numbers added
  where a series is detected, language/script kept. Approve all or
  per show, **undo** the batch.
- **AI duplicate + broken link checker** (Studio → AI tools →
  Link checker) — scans one channel or all your channels:
  duplicates (same video / near-same title+duration), deleted/
  private YouTube videos (API check with `YOUTUBE_API_KEY`, oEmbed
  fallback), wrong/missing durations repaired from YouTube, dead
  custom URLs (HEAD check). One-tap remove/repair. A **weekly
  auto-check** runs on the server and notifies the owner only when
  issues are found, respecting notification prefs.
- **AI playlist-to-channel** (Studio) — paste a YouTube playlist
  URL, channel URL/@handle, or a list of video links; AI groups
  videos into themed channel proposals (topic/language/duration)
  with name, generated logo and shows; rename, tick and create the
  selected channels in one go (24/7 + logo overlay on, deduped).
  Uploader-only, like the rest of Studio.
- **AI staff scheduler** (Admin → Rota) — employees set **My
  availability** in the rota tab; AI builds the weekly rota from
  availability, approved leave, holidays, min-staff, max hours,
  fairness (hours + weekends balanced) and busy-day demand from
  viewing analytics. Preview shows understaffed warnings, leave
  conflicts and a fairness summary; remove shifts, then publish
  into the existing rota (staff notified). New permission toggle
  **AI staff scheduler** (`rota.ai`); employee publishes are
  approval-gated like other major actions.

## v10 — Telnexa AI, uploader Studio, notification control, exact volume, faster wake-up

**No manual SQL.** The server auto-migrates on boot (AI auto-fill
rules/batches, uploader requests, remembered previous volume).
**No new required environment variables.** Telnexa AI is a
**built-in smart engine** (topic understanding + YouTube search
ranking) and works with no AI key. Optionally set `OPENAI_API_KEY`
(plus optional `OPENAI_BASE_URL` / `OPENAI_MODEL`) on Render to
polish AI channel names/descriptions only; if it is missing or
fails, the built-in engine is used automatically. The UI labels it
honestly as "Telnexa AI (built-in)".

- **AI auto-generated channel (Studio)** — type an idea such as
  "gujarati bhajan morning" or "kids cartoon hindi" (chips,
  language, audience and mood options included). AI plans the name,
  description, category and a generated SVG logo, searches YouTube
  with the existing `YOUTUBE_API_KEY`, dedupes and duration-orders
  the shows, and shows a preview you can edit, trim and re-roll
  before creating. The new channel gets a channel number, 24/7
  auto programming on and the logo overlay on. Without a YouTube
  key you get a clear message and can still create the channel and
  add shows manually. Optional daily/weekly AI top-up can be set
  at creation.
- **AI auto-fill for existing channels (Studio)** — per channel:
  topic/keywords, how many, one-time / daily / weekly top-up,
  minimum duration, skip Shorts/live, language. Preview queue with
  approve/reject, or full-auto. Dedupes against existing and
  previously seen videos, notifies on add (respecting notification
  prefs), and keeps history with **undo last batch**. A server job
  runs due daily/weekly top-ups.
- **Studio only for uploaders** — normal users do not see Studio in
  the nav, bottom bar or home. Home/Profile has **Become an
  uploader** (instant self-serve by default; Admin → Global
  settings can require approval; super admin can grant/revoke in
  Admin → Users, including approving pending requests). Existing
  channel owners/editors and staff/admin are grandfathered, so
  nobody loses their channels. The server enforces it: non-uploaders
  cannot create channels or add shows (clear 403), but can watch,
  use the guide/remote, add Store channels and favourite. Uploaders
  get a badge on their profile.
- **Notification control (Profile → Notifications)** — master
  ON/OFF for **all** notifications, per-type toggles (new uploads,
  reminders, announcements, offers, AI adds) and per-channel
  toggles (bell on guide/Store/channel rows plus the list in
  Profile). Master off overrides everything; a channel switched
  off overrides its type. Applied server-side to both push and
  in-app notifications.
- **Exact volume** — one integer 0–100% source of truth shared by
  remote, TV and voice; the exact % shows on the remote, the TV
  on-screen display and the mobile player. +/- steps are exactly 5
  (hold to repeat smoothly), the remote slider maps linearly and
  sticks (optimistic state, stale socket echoes cannot drag it
  back), mute remembers and restores the exact previous volume,
  volume-up unmutes, and YouTube/HTML5 volume is applied and read
  back. Mobile-player volume is per-device (remembered on that
  phone) and separate from TV volume. No drift after channel
  change or refresh.
- **AI in other places** — "For you" recommendations on home with
  a why line, natural-language smart search ("funny gujarati
  comedy for evening"), Studio description + tags generator,
  schedule optimiser (best times by category, one-tap apply),
  duplicate/low-quality cleanup suggestions, admin announcement/
  offer writer with tone options, plain-English analytics
  insights, and a Hinglish-aware help assistant (knowledge base
  first). Each has an on/off switch in Admin → Global settings →
  Telnexa AI & uploaders.
- **Server wake-up** — Render free still sleeps after ~15 idle
  minutes; that cannot be fully removed on the free tier, so v10
  minimises and hides it: keep-alive GitHub workflow every
  5 minutes with retries, instant warm-up ping on app load and
  when the tab returns, preconnect/dns-prefetch to the backend,
  cached guide/channels shown instantly with a "waking server"
  message instead of a blank failure, tuned read retries, socket
  reconnect with state resync, fast `/api/ping`, and Admin →
  System health showing last ping, ping count, uptime and
  cold-start count. **Free-hours warning:** one always-awake free
  service uses roughly 720–744 of Render's 750 free instance
  hours per month — only keep this one service awake.
  **Optional extra:** create a free UptimeRobot account, add an
  HTTP(s) monitor for `https://setupbox-2xzt.onrender.com/api/ping`
  with a 5-minute interval, and enable alerts if you want them.
  A paid Render instance removes sleeping entirely.
- **Demo mode** adds a non-uploader viewer login
  (`viewer@example.com` / `demo1234`) next to the demo super admin
  and employee, so the uploader gate can be tried end to end.

## v9 — Premium, promo codes, staff HR, face-scan clock, homepage offers

**No manual SQL.** The server auto-migrates on boot (new tables:
promo codes/redemptions, billing invoices, leave, holidays, rota,
swaps, onboarding, knowledge base, meetings, staff folders/files;
`channels.premium_only`). One optional pair of new environment
variables for Stripe payments (below) — everything else works
without them.

- **Premium plans + billing (5)** — Profile → Premium: free vs
  Premium, expiry/days left, billing history. Premium gives a
  higher channel/show limit multiplier, a Premium badge and
  premium-only channels (Studio toggle; free users cannot add them
  from the Store or join by code). Admin → Premium & billing:
  grant/revoke premium (employee grants need super-admin approval),
  invoices. Price label, days per payment and the multiplier live
  in Admin → Global settings → Premium.
- **Stripe checkout (optional)** — create a product + recurring
  price in the Stripe dashboard, then set on Render:
  `STRIPE_SECRET_KEY` (the secret key starting `sk_`, **not** the
  publishable key) and `STRIPE_PRICE_ID` (starting `price_`), then
  redeploy. Until then users see a clear "online payment is not
  set up yet" message — no fake payment is ever taken. Optional
  webhook endpoint: `POST /api/premium/webhook` (the server
  re-verifies the checkout session with Stripe before granting).
- **Promo codes (6)** — Admin → Promo codes: free premium days or
  % off, expiry, max uses, campaign name, usage stats. Users
  redeem in Profile → Premium; each user can use a code once.
  Demo codes: `WELCOME30` (30 premium days), `SAVE20` (20% off).
- **Employee profile + ID card (15)** — Admin → My profile & ID:
  photo (upload/link), department, job title, employee code,
  manager, joining date, phone, address, emergency contact,
  printable ID card. Employees edit their own contact details;
  admins (permission toggle) edit anyone including hourly rate.
  Rate/emergency contact/phone/address are never shown to other
  staff or normal users.
- **Leave (16)** — apply (annual/sick/personal/unpaid), approve/
  reject with note, balances per type, holiday calendar, who is
  off today. **Shift rota (17)** — weekly grid, assign shifts,
  swap requests with admin approval, understaffed-day warnings,
  minimum-staff setting. **Payroll helper (18)** — hourly rate per
  employee, monthly payslip from attendance (hours over 8/day at
  1.5x overtime, breaks excluded), print/PDF via browser print,
  CSV export (employee exports need approval). It is a helper,
  not tax/statutory payroll.
- **Onboarding (19)** — templates + per-employee checklist
  (contract, ID document upload, training links, face
  registration, SOPs, manager sign-off) with progress.
  **Knowledge base (20)** — searchable staff SOPs by category;
  edit needs its own permission. **Meetings (25)** — agenda,
  attendees, minutes; action items auto-create staff tasks.
  **Staff files (26)** — shared folders with per-folder permission
  toggles, upload from device (max 5MB) or link.
- **Attendance control (A)** — Admin → Attendance control:
  clock any staff member in/out, start/end breaks, add/edit/
  delete entries (employee deletes need approval), mark absent/
  leave, fix breaks, grant one-time bypass, reset a face — every
  change audited with a reason note.
- **Forgotten clock-out fix (B)** — a shift left open from a
  previous day (Europe/London) auto-closes at the employee's
  shift end or London midnight, flagged "auto-closed, needs
  review", and the employee can clock in fresh next day. Manual
  clock-out of a stale shift explains this instead of dead-ending.
- **Homepage offers (C)** — Admin → Homepage offers: publish ads,
  offers and announcements to a dedicated "Offers &
  announcements" section on the user homepage. Media by link or
  upload from device (image/GIF/short video, max 5MB), title,
  text, CTA button/link, schedule, audience (everyone / free /
  premium), on/off. Top banners (Admin → Banners) also accept
  upload/link media now.
- **Proof attachments (D)** — problem reports and internal chat
  accept image/video proof by upload or link, with inline
  preview for admin.
- **Face-scan clock in/out (E)** — employees cannot open the
  staff area until clocked in (super admin exempt; toggle in
  Admin → Global settings → Staff clock-in & face scan).
  Clock in **and** out need a face scan: in-browser ML
  (face-api.js, models lazy-loaded from the jsDelivr CDN only on
  the clock screen). Only the 128-number face descriptor is
  stored server-side — never a photo. Employees register their
  face the first time (3 samples averaged) and can re-register
  from My profile (admin notified/audited). If the camera/models
  are unavailable the employee sees a clear error and the admin
  can grant a one-time bypass or reset the face — it never
  silently lets anyone in. Needs HTTPS + camera permission;
  test with a real face after deploying.
- Every new admin section has its own per-employee permission
  toggle (Admin → Employees), enforced on the server. Demo mode
  seeds premium, promo codes, offers, leave, rota, KB, onboarding,
  a meeting, files, and a demo employee
  (`employee@example.com` / `demo1234`) already clocked in with a
  demo face + bypass so the gate is testable without a camera.


## v8.1 — channel logo on every video + global settings

**No manual SQL and no new environment variables.** The server
auto-migrates (`channels.logo_overlay`, `global_settings`) on boot.

- **Logo on video (TV bug)** — Studio → channel → *Logo on video*:
  ON/OFF per channel (off by default; new-channel form has the toggle).
  Logo can be PNG/JPG/WebP/SVG, an animated **GIF**, or a short
  **5–10 second muted MP4/WebM** loop — by URL or upload
  (image/GIF ≤ 2MB, video ≤ 5MB and ≤ 15s). Blank media uses the
  channel logo. Corner (4), size, opacity, margin, animation
  (always / show now-and-then TV-style / soft fade), show + interval
  seconds, background pill, and a live preview. It renders on the TV
  player, phone live, catch-up/watch and the mini-player, never
  blocks taps, and video logos pause when the tab is hidden.
  Owner/editor only; Store view-only members cannot change it.
- **Admin → Global settings** — user-side settings for **all** users,
  applied live over the socket (no redeploy): site name/logo/support
  email/footer; feature toggles (registrations, store, guest mode,
  voice, catch-up, auto-sync, push, **share**, maintenance, and logo
  overlay **on / force-on / force-off**); user defaults (theme,
  accent, captions, quality, data saver, notifications, guide
  density); limits (max channels/user, shows/channel, auto-sync
  follows, upload KB — 0 = unlimited); home rows (featured, banners,
  continue watching, recommendations); maintenance message.
  Employees need the *Global settings* permission toggle, and their
  changes wait for super-admin approval (*settings.change*).
  **Precedence: admin force > user preference > admin default.**
  Limits/features are enforced on the server, not just hidden.

## v8 — advanced admin + employees

**No manual SQL and no new environment variables.** The server
auto-migrates the new tables on boot. The white admin sidebar is grouped
(Dashboard / People / Content / Communication / System) and every new
section has its own per-employee permission toggle (Employees → Edit),
enforced on the server as well as hidden in the UI. Existing employees
keep their old toggles — switch the new sections on for them.

- **2 Custom roles builder** — create/clone/edit/delete roles with
  permission toggles; assign in Employees → Edit → Role. Per-employee
  overrides apply on top; role edits update assigned employees instantly.
- **3 Employee activity** — online now, last login, actions today/week,
  recent actions feed.
- **4 Tasks** — assign with priority/deadline, employee status
  (todo/in-progress/done), comments, overdue highlight, notifications.
- **5 Attendance** — clock in/out + breaks (sidebar button for all
  staff), weekly timesheet, late/absent flags vs shift times, CSV export.
- **6 Performance** — per-employee weekly/monthly tasks, on-time rate,
  actions, hours, approvals handled, CSV export.
- **7 Internal chat** — staff-only channels (#general + your own) and
  DMs, realtime, unread badges, typing, pinned messages.
- **8 Approvals for major stuff** — employee delete user/channel, bulk
  delete, feature-flag changes, announcements to everyone and data
  exports (configurable per role/employee; ban optional) are queued, not
  executed, until a super admin approves. Employees can also report a
  problem to the super admin with a priority.
- **10 IP / device restriction** — per-employee allowed IPs (exact or
  CIDR) and trusted-device approval for new devices. Super admins exempt.
- **16 Bulk actions** — multi-select users/channels: ban/unban/verify/
  feature/hide/delete with a result summary (major ones approval-gated).
- **17 Scheduled announcements** — timed/recurring, audience targeting
  (all/new/verified/premium), history and cancel.
- **18 Banners & notices** — homepage banners and a maintenance notice
  bar with colours, image, link, schedule and preview; shown in the app.
- **19 Live dashboard** — online now, watching now per channel, viewers
  chart, signups today, live activity, auto-refresh.
- **20 Advanced analytics** — retention, growth, top searches (searches
  are now logged), device/country split from login headers (unknown when
  unavailable — never invented), signup→watching funnel, CSV export.
- **21 Custom dashboard widgets** — reorder (drag or ↑↓) and hide
  widgets; layout saved per staff account.
- **23 Alerts** — signup spikes, old approvals, overdue tasks,
  email/push problems → alert centre + push/email to the super admin.
- **24 Feature flags + maintenance mode** — registrations, store,
  auto-sync, voice, catch-up, push, guest mode; maintenance page for
  normal users while staff bypass. Changes audited.
- **26 System health** — version/uptime, database status/size/tables,
  YouTube API quota estimate, email/push status, keep-alive last ping,
  memory and recent server errors.

Demo mode seeds a demo employee (`employee@example.com` / `demo1234`)
with a Content Lead role, a task, staff chat and a banner.


## v7.1 — mobile TV is LIVE like a real TV (no seeking)

**No manual SQL and no new environment variables.**

- **Mobile live channels behave like TV:** opening a channel (mobile TV,
  guide "Watch live", favourites/recents, channel up/down, mini-player)
  joins at the **broadcast position** from the server schedule
  (scheduled / 24-7 / rotation channels), shows a red **LIVE** badge with
  programme start–end times, stays synced to the live edge (drift is
  corrected automatically), and rolls to the next programme at
  boundaries.
- **The bottom slider cannot change duration in LIVE:** it is a
  display-only progress bar (elapsed / remaining). Double-tap ±10s,
  long-press 2×, the speed menu and Watch-from-start are all off in
  LIVE. Centre prev/next changes **channel**, like a TV remote.
  Pausing shows "Paused — tap play to return to LIVE"; resuming jumps
  straight back to the live edge.
- **Catch-up stays seekable:** guide "Catch up" / "Watch from start",
  Continue watching, and tapping a show in the channel drawer open
  **CATCH-UP** mode (labelled, not LIVE) with a working seek slider,
  speed menu and resume position. "Watch live" in the player menu
  returns to the broadcast.
- Desktop/TV player was already locked and is unchanged.
- Honest limit: third-party **embed** sources cannot be seeked by
  Telnexa cross-origin, so live-edge correction is best-effort there;
  YouTube and direct MP4/WebM/HLS sources are fully synced.


## v7 — advanced guide, 7-day catch-up, 24/7 auto programming, voice assistant

**No manual SQL and no new environment variables.** The server auto-migrates
the new columns on boot (`channels.category`, `channels.programming_settings`,
`shows.category`, `shows.description`). No AI/OpenAI key is needed — the
scheduler is a deterministic rule-based engine on your own server.

### Advanced organised guide (`/guide`)
- **Desktop/TV:** professional EPG grid — sticky channel column (number,
  logo, name), 30-minute time ruler, red now-line, programme blocks sized by
  duration with title/time and LIVE / CATCH-UP / NEW / PINNED / category
  badges, live progress bar, category colour accents, comfortable/compact
  density, jump-to-now, arrow-key navigation + Enter, and a programme detail
  panel (poster, description, Watch live / Watch from start / Catch up /
  Send to TV / Remind me).
- **Mobile:** organised channel cards with now/next/later, day chips,
  filters/search, catch-up badges, tap a programme for the detail sheet.
  No horizontal overflow; bottom-nav safe.
- **Day selector:** past 7 days (catch-up) + Today + Tomorrow.
  Filters: All / Favourites / My channels / From Store, category chips
  (General, News, Movies, Music, Kids, Sports, Comedy, Drama, Documentary,
  Devotional, Education, Food, Travel, Tech, Gaming, Lifestyle) and search.
  Organised strips above the grid: **On now**, **Starting soon**,
  **Catch-up highlights**.
- Guide data reflects 24/7 auto programming, daily scheduled shows and
  catch-up availability from the server clock, so TV, phone and desktop agree.

### Catch-up TV (7 days)
- Any programme that aired in the last 7 days — scheduled or
  24/7-programmed — can be watched **from the start** from the guide
  (past day chips or Catch-up highlights). Badges show CATCH-UP and the
  detail panel shows "available until <date>"; expired programmes (>7 days)
  are not offered and the server rejects them.
- Playback is **personal** (`/watch` on phone/desktop, custom Telnexa UI,
  never the phone's native viewer) so it never disturbs anyone watching
  live, or **Send to TV** to play it on your paired TV. Catch-up feeds
  Continue Watching on Home.
- Server endpoints: `GET /api/epg?dayOffset=-7..1` (alias `/api/guide`),
  `POST /api/catchup/play`.

### 24/7 auto programming (AI programme guide)
- Studio → pick a channel → **24/7 auto programming** → enable. The whole
  day is filled automatically from the channel's shows using their
  durations — like a real TV network. Tuning in joins mid-programme at the
  correct offset (server clock is authoritative).
- Rules: **smart shuffle** with a **no-repeat window** (hours), never the
  same show back-to-back (when the channel has more than one show),
  **daypart rules** (Kids/Education mornings, News morning/evening,
  Movies/Drama evenings, Devotional morning/evening… — set each show's
  **Category** in Studio), **premiere priority** (new uploads, including
  auto-synced ones, get prime-time slots first), **regenerate daily or
  weekly**, and **Shuffle again** for a fresh line-up.
- **Manual override:** pin a show at a fixed time every day; daily
  scheduled shows also keep their slots. Auto programming fills the gaps
  around them. A live preview of today's generated schedule is shown in
  Studio before you save.
- Deterministic seeded schedule: every viewer/TV/phone sees the same
  line-up. Missing durations use labelled estimates (30 min shows,
  90 min movies) — set real durations in Studio for exact timings.
- Endpoints: `GET/PATCH /api/channels/:id/programming`,
  `POST /api/channels/:id/programming/preview`. Editors only.

### Voice assistant upgrade
- Floating mic button on mobile + desktop, and a full panel on the Remote.
  Speech recognition where the browser supports it (Chrome/Edge/Android;
  iOS Safari support is limited) with a **typed fallback** everywhere, and
  optional **spoken replies** toggle.
- Try: "play Music", "play channel 102", "what's on now / at 8 / tonight",
  "next channel", "previous channel", "volume up/down", "mute", "pause",
  "restart", "catch up <show>", "remind me for <show>", "search <...>",
  "open guide", "sleep timer 30 minutes" — plus Hinglish: "channel badlo",
  "awaaz kam karo", "awaaz badhao", "shuru se chalao", "guide kholo",
  "music chalao", "abhi kya chal raha hai".
- Fuzzy matching finds channels/shows even with imperfect names.
  Voice from the phone controls the paired TV; the TV itself stays locked.
  Without a paired TV, playback starts on your device instead.


## v6.2 — direct YouTube @handle auto-sync

No need to hunt through search tabs any more — type the @handle and go:

- **In any channel:** Studio → pick the channel → **Auto-sync from
  YouTube** → enter the YouTube **@handle** (also accepts a bare handle
  without @, `youtube.com/@handle`, `/channel/UC...`, `/c/name`,
  `/user/name` or a raw `UC...` id) → **Find channel** shows a preview
  (avatar, name, @handle, subscriber/video counts when available) →
  choose include-latest (0/5/10/25), position, skip Shorts/live/
  premieres, max shows and notifications → **Start auto-sync**.
- **While creating a channel:** the New Channel form has an optional
  **Auto-sync from YouTube** block with the same @handle input and
  preview, plus one-tap **Use YouTube channel name** / **Use YouTube
  logo** quick-fill. Creating the channel starts the follow and imports
  the chosen latest videos in one go. If the @handle cannot be found,
  nothing is created and you are offered **Create channel without
  auto-sync** instead — never a broken follow.
- **Lookup:** with `YOUTUBE_API_KEY` set the server resolves handles via
  the Data API (`channels?forHandle=`, 1 quota unit, cached 10 min).
  Without a key it best-effort reads the public channel page / RSS
  feed — YouTube sometimes blocks those lookups from server IPs, in
  which case you get a clear error; set `YOUTUBE_API_KEY` on Render for
  reliable @handle lookup, or paste the `UC...` channel id. Lookups are
  rate-limited; duplicate follows are rejected with a friendly message;
  only channel owners/editors with a verified email can start auto-sync.
- The search route (Add from YouTube → Channels tab → Auto-sync) still
  works exactly as before. Timing is unchanged: checks about every
  15 minutes, so new uploads appear within ~15 minutes.

## v6.1 — white professional admin + employees with permission toggles

- **Admin is now white-only and looks completely different from the app:**
  clean white/light-grey SaaS dashboard (slate text, one indigo accent, crisp
  tables and stat cards) — no teal cinema theme, gradients or glass. Your
  app theme (dark/light/accent) never leaks into `/admin`, and leaving admin
  restores the app exactly as it was. Mobile admin uses white top tabs.
- **Employees:** super admins (your `ADMIN_EMAILS` accounts + existing
  admins, auto-migrated) can make other people employees from
  **Admin → Employees** (by email, with a preset) or **Admin → Users →
  Make employee**. If the email has no account yet it becomes a pending
  invite (emailed via Brevo when configured) — when that person registers
  with the same email, staff access switches on automatically.
- **Per-feature toggle switches** for every employee, grouped: view
  overview, view analytics, view users, verify users, ban/unban, delete
  users, view channels, feature/hide channels, delete channels, send
  announcements, view audit log, export data (CSV). Presets to start from:
  **Support, Moderator, Analyst, Manager** — then customise the toggles.
  Managing employees stays super-admin only and cannot be granted.
- **Enforced on both sides:** employees only see the sidebar sections and
  buttons their toggles allow, and the server returns 403 for anything
  else. Toggle changes apply **immediately** — no re-login. Employees
  cannot promote themselves or edit super admins. Suspend or remove an
  employee any time; every staff action and permission change is in the
  audit log.

No manual SQL — the server auto-migrates (staff columns + employee invites).

## v6 — push notifications, captions off, share cards, admin + analytics, Android app kit

- **Real push notifications** (app closed) for new auto-sync uploads, show
  reminders and admin announcements — needs VAPID keys on Render, see
  "Web Push (VAPID)" near the end. Preferences in Profile → Notifications.
  iPhone: install to Home Screen first (iOS requirement).
- **YouTube captions stopped** everywhere by default (TV, mobile, mini);
  turn on in Profile → Playback or the mobile player menu if wanted.
- **Share links with preview cards** — share any channel to WhatsApp/Telegram/X
  with a rich preview; public page at `/c/<code>`.
- **Admin panel at `/admin`** (Studio moved to `/studio`): users, channels,
  featured/hidden, announcements, audit. Make yourself admin with
  `ADMIN_EMAILS` on Render (see end of README).
- **Analytics** in Admin (active users, watch time, plays/new users charts,
  top channels/shows) + per-channel stats in Studio.
- **Android app (Play Store ready)** — installable PWA + TWA kit in
  `android/`; see "Android app / PWA install (v6)" near the end. The signed
  .aab needs your own keystore + Play developer account ($25).

No manual SQL — the server auto-migrates. New optional Render env vars:
`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `ADMIN_EMAILS`,
`PUBLIC_API_URL`, `ANDROID_PACKAGE_NAME`, `ANDROID_SHA256_FINGERPRINT`.

## v5.3 — YouTube auto-sync + mobile TV + mobile extras

### Auto-sync YouTube channels (new uploads add themselves)

Yes — follow a YouTube channel and every new upload is added to your
Telnexa channel automatically:

- **Studio → Add from YouTube → Channels tab → Auto-sync** (or
  "Auto-sync new uploads" while browsing a channel). Choose the target
  Telnexa channel (owned/editable only — Store view-only channels
  cannot be managed), where new uploads go (beginning/end), how many
  existing videos to include now (0/5/10/25), skip Shorts / live
  streams / premieres, a max-shows cap (none/50/100 — prunes the
  oldest auto-added shows only; manual shows and the show currently
  playing on a TV are never pruned), and notifications on/off.
- Each Telnexa channel in Studio has an **Auto-sync** section listing
  followed YouTube channels with status, last checked, last added,
  **Sync now**, **Pause/Resume** and **Remove follow**. Removing a
  follow does not delete shows already added.
- **Timing, honestly:** it is not literally the same second. The
  server checks every **15 minutes** (`YT_SYNC_MINUTES` env on Render
  can change it, minimum 5), so a new upload appears within ~15
  minutes of going live on YouTube. The v5.2 keep-alive helps: if the
  free Render server is asleep, the check waits until it wakes.
- With `YOUTUBE_API_KEY` set it uses the Data API uploads playlist
  (~2 quota units per follow per check after the first), which gives
  durations and reliable live/premiere filtering. Without a key — or
  if the API fails — it falls back to YouTube's public RSS feed
  (latest 15 videos, no quota); Shorts/live filtering is then
  best-effort. A Short is detected as ≤60s or tagged #shorts (YouTube
  has no explicit Shorts flag in the API).
- Duplicates never re-add: seen video ids are remembered, so deleting
  an auto-added show keeps it deleted. A skipped live stream is added
  later as a normal video once it ends; a skipped premiere stays out.
- New uploads broadcast live to channel members and show a TV/phone
  toast ("New upload added to <channel>: <title>") if notifications
  are on. Only channel owners/editors can manage follows, and
  creating one needs a verified email. No manual SQL — the server
  auto-migrates the new `youtube_follows` table on boot.

### Mobile TV view (TV is back on phones)

Opening **TV** on a phone now opens a proper personal player —
landscape-first, with a rotate prompt in portrait ("Watch in
landscape" tries fullscreen + orientation lock; iOS Safari may not
allow locking, so rotate manually there — the layout works in any
landscape viewport, safe-area aware).

- Custom Telnexa controls: close/minimise, channel + show title,
  guide/channel drawer, remote shortcut, PiP where supported,
  favourite heart, centre prev/play/next, left brightness slider,
  right volume slider, lock controls, seek bar with times,
  fit/fill aspect, fullscreen toggle, and a more menu (quality,
  speed 0.5–2×, watch from start, sleep timer, data saver, last
  channel, stop). Controls auto-hide; tap to show.
- **Inline only:** playback stays in our own view — `playsInline`,
  no native controls, never the phone's native video viewer, no
  YouTube branding/controls. Embed sources are best-effort (the
  embedded site may limit seek/volume).
- It is personal viewing ("Watching on this phone") and never
  hijacks the paired TV; the Remote still controls the real TV.
  Desktop/TV `/tv` is unchanged (locked: volume/channel/Home only).
- Brightness is in-app only (a filter over the video) — a web page
  cannot change your phone's system brightness.

### Mobile extras

- **Gestures** in the phone player: swipe up/down = channel +/− with
  channel banner, double-tap sides = −10s/+10s with ripple,
  double-tap centre or pinch = fit/fill, swipe on the left/right
  edge = brightness/volume, long-press = 2× speed while held.
- **Mini-player:** leaving mobile TV to browse keeps a floating,
  draggable mini-player in our UI — tap to expand back, ✕ to stop.
- **Continue watching + Recently watched** on mobile home, with
  resume position (stored on this device). **Favourite channels**
  (heart in player/guide/drawer, favourites row + guide filter) and
  **recent channels** quick-switch (home row + Last channel).
- **Sleep timer** in the phone player and on the Remote
  (15/30/45/60 min, fades out then pauses; the phone/app must stay
  open for it to fire).
- **Data saver** toggle caps quality at 480p and is remembered;
  default quality also adapts to `navigator.connection`
  (slow/save-data networks start lower). Playback speed menu
  0.5/0.75/1/1.25/1.5/2×.
- **Haptics** on remote/player taps and **wake lock** while watching,
  where the browser supports them (iOS Safari has no vibrate API;
  wake lock needs iOS 16.4+).
- **Bottom navigation** on mobile (Home, Guide, TV, Remote, Studio),
  safe-area aware, hidden in the landscape player.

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
   key**, name it `Telnexa`, copy the key (shown once).
4. On Render → your backend service → **Environment**, add:
   - `BREVO_API_KEY` = the key from step 3
   - `EMAIL_FROM` = `Telnexa <your verified sender email>`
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
git commit -m "Initial commit: Telnexa website"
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

4. Deploy and copy your backend URL, e.g. `https://telnexa-api.onrender.com`.
   Check it works: open `https://telnexa-api.onrender.com/api/health` —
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

4. Deploy and copy your frontend URL, e.g. `https://telnexa.vercel.app`.

## 6. Connect them (CORS)

Back in Render → your service → **Environment** → set:

```
CLIENT_ORIGIN=https://telnexa.vercel.app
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
VITE_API_URL=https://telnexa-api.onrender.com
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

## Android app / PWA install (v6)

Telnexa installs as a proper Android app two ways:

- **Install from Chrome (works now):** open
  https://setupbox-eight.vercel.app in Chrome on Android →
  **⋮ → Install app / Add to Home screen**. Full-screen standalone app,
  maskable icon, and long-press shortcuts **Watch TV** (`/tv`),
  **Remote** (`/remote`) and **Guide** (`/guide`) from the manifest
  (`client/public/manifest.webmanifest`, icons in `client/public/` +
  `client/public/icons/`, screenshots in `client/public/screenshots/`).
- **Google Play Store (Trusted Web Activity):** the `android/` folder
  contains the full kit — `twa-manifest.json` (Bubblewrap config,
  package `app.setupbox.twa`, notifications delegated, Custom Tabs
  fallback), `assetlinks.template.json`, and a step-by-step
  **`android/README.md`** covering both routes: **PWABuilder.com**
  (enter the site URL → Package for stores → Android → download the
  AAB + assetlinks) and the **Bubblewrap CLI**
  (`npm i -g @bubblewrap/cli`, `bubblewrap init --manifest=…`,
  `bubblewrap build`), signing-keystore safety, Play App Signing, and
  the Play Console upload (one-time US$25 developer account).

Two things only you can do, so they are **not** in this zip: create/
keep the signing keystore and upload the signed AAB from your own Play
account. And before the final build, replace the placeholder `[]` in
`client/public/.well-known/assetlinks.json` with the generated
assetlinks (upload-key **and** Play App Signing SHA-256 fingerprints)
and redeploy Vercel — verification must be served from the app domain
`setupbox-eight.vercel.app/.well-known/assetlinks.json`; the backend's
copy on Render (`ANDROID_PACKAGE_NAME` /
`ANDROID_SHA256_FINGERPRINT` env) is a different domain and does not
verify the TWA by itself. Until assetlinks is live the app opens with
a browser bar (Custom Tab fallback), and push notifications in the
TWA likewise need notification delegation + verified assetlinks +
user permission. Full details and honest limits: `android/README.md`.

## v6 backend: push, admin, share pages, analytics

Backend-only notes for v6 (the client/Android pieces live elsewhere).
Everything below is optional and degrades gracefully when unset; the
database auto-migrates on boot as before (no manual SQL needed —
`neon-update.sql` / `neon-database.sql` mirror the same statements).

### Web Push (VAPID)

1. Generate a key pair (prints env lines, writes nothing to disk):

   ```bash
   cd server && npm run vapid
   ```

2. Paste `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (keep secret) and
   `VAPID_SUBJECT=mailto:you@example.com` into Render env vars (or
   `server/.env` locally) and redeploy/restart.
3. Check `GET /api/health` → `pushConfigured: true` and
   `GET /api/push/config` → `{ configured: true, publicKey: "…" }`.

Without VAPID keys push is simply off (`pushConfigured: false`);
subscriptions are still stored, so turning keys on later just works.
Push fires for new YouTube auto-sync uploads (channel owner + members),
due reminders, and admin announcements — each honouring the per-user
toggles at `GET/PUT /api/me/notification-prefs`
(`{ newUploads, reminders, announcements }`, all default `true`).
Dead subscriptions (404/410 from the push service) are deleted
automatically.

### Admin (`ADMIN_EMAILS`)

Set `ADMIN_EMAILS=you@example.com` (comma-separate several) on Render.
Those accounts are auto-promoted to `role: "admin"` on register, login,
any authenticated request, and at boot — there is no self-serve admin
signup any more. Admins can use `/api/admin/*`: overview totals,
user search + verify/ban/role/delete (banning signs the user out
everywhere and blocks login), channel featured/hide/delete,
announcements (in-app socket toast + push to opted-in users),
analytics, and the audit log (`GET /api/admin/audit`).

### Share links

- Share page (OG/Twitter meta, redirects humans into the app):
  `https://<your-backend>/api/share/<SHARE_CODE>`
  → redirects to `<APP_URL>/c/<SHARE_CODE>`.
- Preview data JSON: `GET /api/share/<SHARE_CODE>/data`
  (channel, owner, now playing, show previews, subscriber count).
- Preview image: `GET /api/share/<SHARE_CODE>/og.svg` (1200×630).
- A share code works for public **and** private channels (the code is
  the secret); a channel **id** in place of the code only works when
  the channel is public. Set `PUBLIC_API_URL` to the backend's public
  base URL so OG image URLs are absolute behind proxies (defaults to
  the request host).

### Analytics + captions + Android links

- Clients post `POST /api/analytics/events`
  (`play|heartbeat|store_add|share|channel_view`, `seconds` ≤ 120);
  store subscribes record `store_add` server-side. Owners/editors see
  `GET /api/channels/:id/stats`; admins see `GET /api/admin/analytics`.
- Captions preference: `captionsEnabled` on the user profile
  (default `false`, set via `PATCH /api/profile`); the player enforces
  it client-side.
- Android App Links: set `ANDROID_PACKAGE_NAME` +
  `ANDROID_SHA256_FINGERPRINT` and the backend serves
  `/.well-known/assetlinks.json` (`[]` when unset).

### v8.0.1 — admin "Failed to fetch" fix
CORS now also allows the www twin of CLIENT_ORIGIN and this project's
Vercel preview deployments (setupbox-eight-*.vercel.app); read-only API
calls retry through a Render cold start/restart and show a friendly
retry message instead of the browser's raw "Failed to fetch".
Recommended Render env: CLIENT_ORIGIN=https://setupbox-eight.vercel.app
Vercel env: VITE_API_URL=https://setupbox-2xzt.onrender.com

### v8.0.2 — one live clock: guide == TV == phone
Guide ON NOW, TV, mobile TV, mini-player and remote now-playing all
derive the current programme + offset from the identical server
schedule function (`liveBroadcast`), in one broadcast timezone
(`APP_TIMEZONE`, default `Europe/London`, DST-safe — schedule times
like 20:00 mean 20:00 London even though Render runs UTC). Opening
or refreshing the TV joins mid-programme at the live offset (it no
longer restarts the show), drift is corrected to the live edge,
resume returns to LIVE, and rotation channels follow the guide too.
Explicit show picks / restart / catch-up sent to the TV are
on-demand until the next programme boundary. No manual SQL; optional
Render env: `APP_TIMEZONE=Europe/London` (the default).
