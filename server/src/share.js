'use strict';
/**
 * Public share pages (v6): Open Graph / Twitter meta HTML that redirects
 * humans into the app, plus a generated 1200x630 SVG preview image.
 * Pure string builders — every interpolated value is HTML-escaped.
 */

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Best preview thumbnail for a show: poster, else the YouTube still. */
function showThumbnail(show) {
  if (!show) return '';
  if (show.posterUrl) return show.posterUrl;
  if (show.youtubeVideoId) return `https://i.ytimg.com/vi/${show.youtubeVideoId}/hqdefault.jpg`;
  return '';
}

/**
 * Landing HTML for GET /api/share/:code — crawlers read the meta tags,
 * browsers are sent to `redirectUrl` (meta refresh + JS + plain link).
 */
function buildShareMetaHtml({ title, description, imageUrl, redirectUrl }) {
  const t = escapeHtml(title);
  const d = escapeHtml(description);
  const img = escapeHtml(imageUrl);
  const target = escapeHtml(redirectUrl);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t}</title>
<meta name="description" content="${d}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="SetupBox">
<meta property="og:title" content="${t}">
<meta property="og:description" content="${d}">
<meta property="og:image" content="${img}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:url" content="${target}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${t}">
<meta name="twitter:description" content="${d}">
<meta name="twitter:image" content="${img}">
<meta http-equiv="refresh" content="0;url=${target}">
</head>
<body style="font-family:system-ui,sans-serif;background:#062a30;color:#e6fffa">
<p>Opening <strong>${t}</strong> on SetupBox…</p>
<p><a href="${target}" style="color:#5eead4">Tap here if you are not redirected</a></p>
<script>window.location.replace(${JSON.stringify(String(redirectUrl || '/')).replace(/</g, '\\u003c')});</script>
</body>
</html>`;
}

const truncate = (s, n) => {
  const str = String(s || '');
  return str.length > n ? `${str.slice(0, n - 1)}…` : str;
};

/** 1200x630 teal "premium" preview card as SVG. */
function buildOgSvg({ channel, ownerName = '', nowPlayingTitle = '' } = {}) {
  const name = escapeHtml(truncate(channel?.name || 'SetupBox channel', 42));
  const number = channel?.channelNumber != null ? `CH ${escapeHtml(channel.channelNumber)}` : '';
  const owner = ownerName ? escapeHtml(truncate(`by ${ownerName}`, 48)) : '';
  const now = nowPlayingTitle ? escapeHtml(truncate(`Now playing: ${nowPlayingTitle}`, 64)) : '';
  const logo = channel?.logoUrl && /^https?:\/\//i.test(channel.logoUrl)
    ? `<image href="${escapeHtml(channel.logoUrl)}" x="880" y="150" width="220" height="220" preserveAspectRatio="xMidYMid slice" clip-path="url(#logoClip)"/>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#04222b"/>
<stop offset="0.55" stop-color="#07333d"/>
<stop offset="1" stop-color="#0b4f57"/>
</linearGradient>
<radialGradient id="glow" cx="0.85" cy="0.15" r="0.9">
<stop offset="0" stop-color="#2dd4bf" stop-opacity="0.35"/>
<stop offset="1" stop-color="#2dd4bf" stop-opacity="0"/>
</radialGradient>
<clipPath id="logoClip"><rect x="880" y="150" width="220" height="220" rx="36"/></clipPath>
</defs>
<rect width="1200" height="630" fill="url(#bg)"/>
<rect width="1200" height="630" fill="url(#glow)"/>
<rect x="0" y="606" width="1200" height="24" fill="#14b8a6"/>
${logo}
<text x="80" y="150" font-family="Segoe UI, Arial, sans-serif" font-size="34" letter-spacing="6" fill="#5eead4">SETUPBOX</text>
${number ? `<text x="80" y="230" font-family="Segoe UI, Arial, sans-serif" font-size="44" font-weight="700" fill="#99f6e4">${number}</text>` : ''}
<text x="80" y="330" font-family="Segoe UI, Arial, sans-serif" font-size="76" font-weight="800" fill="#f0fdfa">${name}</text>
${owner ? `<text x="80" y="405" font-family="Segoe UI, Arial, sans-serif" font-size="36" fill="#ccfbf1">${owner}</text>` : ''}
${now ? `<text x="80" y="480" font-family="Segoe UI, Arial, sans-serif" font-size="32" fill="#99f6e4">${now}</text>` : ''}
<text x="80" y="555" font-family="Segoe UI, Arial, sans-serif" font-size="28" fill="#5eead4">Watch it like a real TV channel</text>
</svg>`;
}

module.exports = { escapeHtml, showThumbnail, buildShareMetaHtml, buildOgSvg };
