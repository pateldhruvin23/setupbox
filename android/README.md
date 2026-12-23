# SetupBox on Android — PWA install + Play Store (TWA) kit

SetupBox is already a PWA: anyone can install it from Chrome on Android
(**⋮ menu → Install app / Add to Home screen**) and it runs full-screen
with the shortcuts **Watch TV / Remote / Guide** (long-press the icon).

This folder is everything needed to also ship it on the **Google Play
Store** as a **Trusted Web Activity (TWA)** — a thin signed Android app
that opens `https://setupbox-eight.vercel.app` full-screen, no browser
bar. The website *is* the app: web deploys update the app instantly, no
Play review needed for content/feature changes (only for new AABs).

| File | What it is |
|---|---|
| `twa-manifest.json` | Bubblewrap config: package id, host, name, colours, icons, shortcuts, notifications, version |
| `assetlinks.template.json` | Digital Asset Links template — fill in the SHA-256 fingerprints (step 3) |
| `.gitignore` | Keeps keystores, AABs and passwords out of git — do not remove |

**Defaults used here (change before your first upload — some can never
change after):**

- **Package id:** `app.setupbox.twa`. Change it in `twa-manifest.json`
  (and in the assetlinks file + Render env below) to a reverse-domain id
  you own, e.g. `com.yourname.setupbox`, if you prefer. Once published
  on Play it is permanent.
- **Host:** `setupbox-eight.vercel.app` — if you add a custom domain,
  the TWA host, manifest URLs and assetlinks must all move to that
  domain and you must rebuild/re-upload.
- **Version:** `appVersionCode: 1`, `appVersionName: "1.0.0"`.
- **Notifications:** `enableNotifications: true` (notification
  delegation, so web push shows as real Android notifications — see
  honest limits at the bottom).
- **Fallback:** `fallbackType: "customtabs"` — if verification ever
  fails, the app opens as a Chrome Custom Tab (with a browser bar)
  instead of crashing.

---

## Option A — PWABuilder (easiest, no local Android tooling)

1. Deploy the latest site to Vercel first, so
   `https://setupbox-eight.vercel.app/manifest.webmanifest` serves the
   new manifest, icons and screenshots.
2. Go to **https://www.pwabuilder.com**, enter
   `https://setupbox-eight.vercel.app`, and let it analyse the PWA.
   Fix anything it flags as required (manifest/icons/service worker
   should already pass).
3. **Package for stores → Android.** Set:
   - Package ID: `app.setupbox.twa` (or your own — see above)
   - App name / launcher name: `SetupBox`
   - Version code `1`, version name `1.0.0`
   - Signing: let PWABuilder generate a signing key **or** upload your
     own keystore (step 2 below). If it generates one, the download
     includes the keystore + passwords file — **back those up
     immediately** (see warning below).
   - Notifications: enable notification delegation if offered.
4. Download the package. It contains:
   - `*.aab` — upload this to Play Console (step 4)
   - `assetlinks.json` — already filled with the signing fingerprint
   - the signing keystore + passwords (keep safe, never commit)
5. Do step 3 (assetlinks) with the downloaded `assetlinks.json`, then
   step 4 (Play Console).

## Option B — Bubblewrap CLI (Google's tool, local build)

Needs Node 18+ and a JDK (Bubblewrap will offer to download the Android
SDK/JDK on first run — accept the licences).

```bash
npm i -g @bubblewrap/cli

# Work in a scratch folder OUTSIDE the git repo (the generated Android
# project + keystore do not belong in GitHub):
mkdir ~/setupbox-android && cd ~/setupbox-android
cp /path/to/set-top-box/android/twa-manifest.json .

# Generate the Android project from the live manifest.
# Accept/confirm: host setupbox-eight.vercel.app, name SetupBox,
# package id app.setupbox.twa, version 1 / 1.0.0, notifications Yes.
bubblewrap init --manifest=https://setupbox-eight.vercel.app/manifest.webmanifest

# Build the signed bundle (asks for keystore passwords):
bubblewrap build
# → app-release-bundle.aab   (upload to Play)
# → app-release-signed.apk   (install on your phone to test)
# → assetlinks.json          (generated, fingerprint filled in)
```

Notes:

- `init` writes its own `twa-manifest.json` from the live manifest —
  diff it against the copy in this folder and keep the values above
  (especially `enableNotifications: true`, `fallbackType: "customtabs"`,
  the three shortcuts and the maskable icon URL). After editing
  `twa-manifest.json`, run `bubblewrap update` to regenerate the
  project, then `bubblewrap build` again.
- Test the APK on a real phone before uploading:
  `bubblewrap install` (USB debugging) or copy the APK over. It should
  open full-screen with **no browser bar** once assetlinks (step 3) is
  live; before that it opens as a Custom Tab — that is expected.

### Signing keystore — create once, keep forever

Bubblewrap/PWABuilder offer to create `android.keystore` (alias
`android`) during setup. Or make your own:

```bash
keytool -genkeypair -v -keystore android.keystore -alias android \
  -keyalg RSA -keysize 2048 -validity 9125
# View its SHA-256 fingerprint (for assetlinks):
keytool -list -v -keystore android.keystore -alias android
```

> ⚠️ **KEEP THE KEYSTORE + PASSWORDS SAFE** — back them up in two
> places (e.g. password manager + offline drive), never commit them to
> git (`android/.gitignore` already blocks `*.keystore`/`*.jks`/`*.aab`),
> never paste passwords into chat. With **Play App Signing** (step 4,
> strongly recommended and the default for new apps) Google holds the
> real app-signing key and your keystore is only the *upload* key, so a
> lost upload key can be reset via Play Console support — but it is
> slow and painful. A leaked key lets someone else sign as you.

---

## Step 3 — Digital Asset Links (proves app ⇄ website, removes browser bar)

Android only hides the browser bar (and only delegates notifications)
if the **app's own domain** serves:

```
https://setupbox-eight.vercel.app/.well-known/assetlinks.json
```

listing the app's package name + SHA-256 signing fingerprint(s).
Important details:

- It must be on **`setupbox-eight.vercel.app`** (the TWA host), served
  with HTTP 200, `Content-Type: application/json`, **no redirects**.
  The copy in this repo is `client/public/.well-known/assetlinks.json`
  — it currently contains a placeholder `[]`. **Replace its contents
  with the generated `assetlinks.json`** from PWABuilder/Bubblewrap
  (or fill in `android/assetlinks.template.json`), commit, and redeploy
  Vercel **before** your final build/upload. Verify in a browser that
  the URL shows JSON, not the SetupBox home page (if the SPA rewrite
  ever intercepts it, exclude `.well-known` in `client/vercel.json`).
- Include **both** fingerprints in `sha256_cert_fingerprints`:
  1. your **upload key** fingerprint (from Bubblewrap/PWABuilder/keytool), and
  2. the **Play App Signing** fingerprint — after your first Play
     upload: **Play Console → your app → Test and release → App
     integrity → App signing key certificate → SHA-256**. Play re-signs
     the app, so the installed-from-Play copy carries *this*
     fingerprint; without it, Play installs show the browser bar.
  Then redeploy Vercel again. (Verification is cached by Chrome —
  after fixing assetlinks, clear the app's storage or reinstall to
  re-check.)
- The backend also serves `/.well-known/assetlinks.json` from the
  Render env vars `ANDROID_PACKAGE_NAME` + `ANDROID_SHA256_FINGERPRINT`
  (set those too — comma-separate multiple fingerprints if supported).
  But that URL is on `setupbox-2xzt.onrender.com`, a **different
  domain**, so on its own it does **not** verify the TWA — the Vercel
  file above is the one Android checks. Keep both in sync.

## Step 4 — Google Play Console

1. Create a developer account at **https://play.google.com/console**
   — one-time **US$25** fee, identity verification required. (Personal
   accounts created recently may also need a closed test with a minimum
   number of testers before production access — Play Console will tell
   you during setup.)
2. **Create app**: name `SetupBox`, default language, app (not game),
   free. Accept **Play App Signing** when prompted (default).
3. **Test and release → Testing → Internal testing** first: create a
   release, upload `app-release-bundle.aab`, add your own email as a
   tester, roll out, and install via the opt-in link on your phone.
   Check: full-screen (no browser bar), shortcuts, login, TV/remote,
   notifications permission.
4. Complete the required declarations (Play Console checklist):
   privacy policy URL (a public page on the site — you will need to
   add one), data safety form, content rating questionnaire, target
   audience, ads declaration (none), app access (provide a demo login
   for reviewers if login is required).
5. **Store listing assets you need to prepare:**
   - App icon 512×512 PNG (use `client/public/icon-512.png`)
   - Feature graphic 1024×500 PNG/JPG (make one — not in this kit)
   - Phone screenshots: at least 2 (reuse
     `client/public/screenshots/mobile-home.png` 390×844 and
     `mobile-tv-landscape.png` 844×390, or fresher ones; Play accepts
     320–3840px sides, 16:9 or 9:16-ish)
   - Short description (≤80 chars) + full description
6. Promote the tested release to **Production** (or closed/open testing)
   and submit for review. First review can take days.

### Updating the app later

- Website changes: just deploy Vercel — installed apps pick them up.
- New AAB (icon/name/package/notification changes, target-API bumps):
  in `twa-manifest.json` increase **`appVersionCode`** by 1 every
  upload (must be higher than any previous upload, any track) and set
  a new **`appVersionName`** (e.g. `1.0.1`), then
  `bubblewrap update && bubblewrap build` (PWABuilder: repackage with
  the **same keystore** and bumped version), and upload the new AAB to
  a testing track first. Google also raises the required target API
  level roughly yearly — updating Bubblewrap and rebuilding handles it.

---

## Honest limits

- **No signed AAB is included in this kit/zip, and none can be:** a
  Play-ready bundle must be signed with *your* keystore and uploaded
  from *your* Play developer account ($25). Anyone else's key would
  lock you out of your own app. The steps above produce it in
  ~15 minutes (PWABuilder) once the site is deployed.
- **Push in the TWA** needs all of: `enableNotifications: true`
  (notification delegation, set in `twa-manifest.json`), assetlinks
  verified on the app domain (step 3), the user granting notification
  permission, and the site's web-push subscription working in Chrome.
  If verification fails, the app falls back to a Custom Tab and
  notifications behave like ordinary Chrome web notifications (or not
  at all if permission was never granted). Delegated notifications
  also require a reasonably recent Chrome on the device.
- The TWA is Chrome underneath: it needs Chrome (or another
  TWA-capable browser) installed; on devices without one it falls back
  to a Custom Tab / browser. It is not a native rewrite — performance
  and capabilities are exactly the PWA's.
- `client/public/.well-known/assetlinks.json` ships as placeholder
  `[]`: until you replace it with the real fingerprints and redeploy,
  the Android app will show the browser bar. That is the single most
  common TWA mistake — check the live URL returns your JSON.
