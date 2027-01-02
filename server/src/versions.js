'use strict';
/* v11.4.9 version history (seeded from repo README release notes —
 * real details only). Admin sees always; users only when admin turns
 * on settings.v1149.showVersionsToUsers (default OFF). */
const VERSION_HISTORY = [
  { version: '11.4.9', date: '2027-01-02', title: 'YouTube ads, device upload, face-scan fix',
    details: ['YouTube-link ads now play like YouTube ads (pre/mid-roll, skip after 5s, Ad badge, CTA); old broken campaigns heal automatically.',
      'Image ads can carry audio (upload or link). Advertise dashboard fixed on PC; advanced Admin Ad campaigns (stats, filters, edit, CSV, house vs advertiser).',
      'Studio: upload video from your device (chunked/resumable, up to 50GB per file via R2 storage) with Telnexa controls; embeds never show default controls.',
      'Face scan fixed: recognition library + models now served from Telnexa itself (CSP was blocking the CDN). Descriptor only, never a photo.',
      'PIN eye show/hide + on-screen keypad on every device; Live Score pin/unpin; Staff Files view/download/print fixed; this Versions page.'] },
  { version: '11.4.8', date: '2026-12-31', title: 'Lock-screen background play honesty',
    details: ['Honest lock-screen playback state/position, no ±10s seek in LIVE (prev/next channel instead), live score in lock-screen artist line + artwork, sound restore on every play path, Background Play diagnostic in Profile.'] },
  { version: '11.4.7', date: '2026-12-31', title: 'Glass UI, score strip, in-app dialogs',
    details: ['Premium glass user UI with Admin Classic rollback, Live Score strip on Home/Watch/Guide (football, basketball, cricket, tennis), background-play eligibility widened, house video-ad CSP fix, all native confirm/prompt dialogs replaced with in-app modals, Gemini image generation routing, series daily-slot timing.'] },
  { version: '11.4.6', date: '2026-12-30', title: 'Backend security + auto-deploy',
    details: ['Auto-deploy workflow (skips until AWS secrets set), slow-query report, Google Sign-In + Turnstile (off until keys set), opt-in admin 2FA, load-balancer readiness, attack protections.'] },
  { version: '11.4.5', date: '2026-12-30', title: 'Performance',
    details: ['Batched channel/show queries, gzip + caching, slim guide payload, bigger DB pool + indexes, client dedupe — guide loads far faster.'] },
  { version: '11.4.4', date: '2026-12-30', title: 'SportScore free live scores',
    details: ['Free live scores with no API key needed; manual scores always win; admin toggle + Sync.'] },
  { version: '11.4.3', date: '2026-12-30', title: 'Any-sport Live Score + onboarding',
    details: ['Manual live score for any sport, optional licensed score API, onboarding, Knowledge Base, ADFREE3 offer.'] },
  { version: '11.4.2', date: '2026-12-30', title: 'ADFREE3 promo + Staff Files Drive',
    details: ['3-days ad-free promo code (not Premium), Drive-style Staff Files, Admin polish.'] },
  { version: '11.4.1', date: '2026-12-30', title: 'R2 free-tier guard',
    details: ['Storage usage alerts at 70/85/95% and a 95% guard so R2 stays inside the free tier.'] },
  { version: '11.4.0', date: '2026-12-30', title: 'R2 images + security + legal',
    details: ['Cloudflare R2 image storage, security headers/CSP, rate limits, PIN lockout, Terms/Privacy/Cookies pages.'] },
  { version: '11.3.2', date: '2026-12-29', title: 'Series Daily Flow',
    details: ['Serials get a fixed daily slot: today episode N, tomorrow N+1 (London time).'] },
  { version: '11.3.1', date: '2026-12-29', title: 'Bell panel + background play',
    details: ['Notification bell clipping fix, background-play improvements.'] },
  { version: '11.3.0', date: '2026-12-29', title: 'Organised UI + PIN security',
    details: ['Organised Studio/Advertise/Profile/Admin, Studio/Advertise PIN lock, Reminders, episode auto-organise.'] },
  { version: '11.2.0', date: '2026-12-29', title: 'Manager preset + logo overlay',
    details: ['Manager role preset, channel logo overlay default small top-right, collage logo tool, duplicate preview, responsive audit fixes.'] },
  { version: '11.1.0', date: '2026-12-28', title: 'Advance UX',
    details: ['Command palette, My List, onboarding, offline banner, install prompt.'] },
  { version: '11.0.2', date: '2026-12-28', title: 'UI-perfect audit',
    details: ['TV controls, hero, Store, nav and Advertise layout fixes across phone/laptop/TV.'] },
];
function createVersions({ app, wrap, fail, optionalAuth, staffUser, adminV8, currentVersion }) {
  app.get('/api/versions', optionalAuth, wrap(async (req, res) => {
    const show = adminV8.settings()?.v1149?.showVersionsToUsers === true;
    const staff = req.user ? staffUser(req) : null;
    const isStaff = !!staff && ['super_admin', 'admin', 'employee'].includes(staff.role);
    if (!show && !isStaff) throw fail(404, 'Version history is not public yet', 'versions_hidden');
    res.json({ current: currentVersion, showToUsers: show, versions: VERSION_HISTORY });
  }));
  return {};
}
module.exports = { createVersions, VERSION_HISTORY };
