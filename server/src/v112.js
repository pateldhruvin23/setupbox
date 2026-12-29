'use strict';
/** v11.2.0 helpers: AI report safety, announcement recipients,
 * duplicate preview, collage logo, manager role. Pure + tested. */

const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Only an explicit homepage/offer/banner publish may publish. */
function explicitPublishIntent(text) {
  const t = String(text || '').toLowerCase();
  return /\b(publish|go live|live kar|live karo)\b/.test(t)
    && /\b(homepage|home page|offer|banner)\b/.test(t);
}
function approvalPublishes(approval) {
  const p = approval?.payload || {};
  return (p.kind || approval?.action) === 'publish_offer' && p.explicitPublish === true;
}
function isLegacyAiOffer(banner) {
  return banner && banner.source === 'ai-team' && banner.explicitPublish !== true
    && banner.enabled !== false;
}

/** Announcement audience: 'all' = every non-banned account (staff,
 * unverified and free included). Breakdown explains the count. */
function announcementAudience(users, target = 'all', isPremium = () => false, now = Date.now()) {
  const all = Array.isArray(users) ? users : [];
  const banned = all.filter((u) => u.banned);
  const eligible = all.filter((u) => !u.banned);
  const targets = eligible.filter((u) => {
    if (target === 'new') return now - new Date(u.createdAt).getTime() < 7 * 86400000;
    if (target === 'verified') return !!u.emailVerified;
    if (target === 'premium') return !!isPremium(u);
    return true; // all / everyone
  });
  return {
    targets,
    breakdown: {
      target, totalUsers: all.length, eligibleUsers: eligible.length,
      excludedBanned: banned.length, recipients: targets.length,
      note: target === 'all'
        ? `Everyone: ${targets.length} of ${all.length} accounts (${banned.length} banned excluded). In-app announcement is stored for all recipients; push only reaches devices with push on.`
        : `${targets.length} of ${all.length} accounts match “${target}” (${banned.length} banned excluded).`,
    },
  };
}

const normTitle = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const showKey = (s) => {
  const vid = s.youtubeVideoId || s.youtube_video_id || s.videoId || '';
  if (vid) return `yt:${vid}`;
  const url = String(s.sourceUrl || s.source_url || s.url || '').trim().toLowerCase();
  if (url) return `url:${url}`;
  return `title:${normTitle(s.title)}`;
};
/** Preview-only duplicate plan: keep first, list extras. No deletion. */
function dedupePlan(shows) {
  const seen = new Map(); const groups = [];
  for (const s of shows || []) {
    const k = showKey(s);
    if (!k || k === 'title:') continue;
    if (seen.has(k)) {
      let g = groups.find((x) => x.key === k);
      if (!g) { g = { key: k, keep: seen.get(k), remove: [] }; groups.push(g); }
      g.remove.push(s);
    } else seen.set(k, s);
  }
  const removeIds = groups.flatMap((g) => g.remove.map((s) => s.id));
  return {
    groups: groups.map((g) => ({
      key: g.key,
      keep: { id: g.keep.id, title: g.keep.title },
      remove: g.remove.map((s) => ({ id: s.id, title: s.title })),
    })),
    duplicateCount: removeIds.length, removeIds,
  };
}

/** Collage logo as SVG data URL from up to 6 avatar URLs (no fetch,
 * no CORS canvas problem; browser renders remote images in SVG only
 * when used as <img> in some engines, so client canvas is primary —
 * this is the server fallback / preview). */
function collageSvg(urls, name = 'Telnexa') {
  const list = (urls || []).filter((u) => /^https?:\/\//i.test(String(u || ''))).slice(0, 6);
  const n = Math.max(1, list.length);
  const cols = n <= 2 ? n : n <= 4 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  const W = 800; const H = 800; const cw = W / cols; const ch = H / rows;
  const cells = list.map((u, i) => {
    const x = (i % cols) * cw; const y = Math.floor(i / cols) * ch;
    return `<image href="${esc(u)}" x="${x}" y="${y}" width="${cw}" height="${ch}" preserveAspectRatio="xMidYMid slice"/>`;
  }).join('');
  const label = list.length ? '' : `<text x="400" y="430" font-family="Arial" font-size="72" fill="#fff" text-anchor="middle">${esc(String(name).slice(0, 18))}</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#07332f"/>${cells}${label}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

module.exports = {
  explicitPublishIntent, approvalPublishes, isLegacyAiOffer,
  announcementAudience, dedupePlan, collageSvg, normTitle,
};
