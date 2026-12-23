'use strict';
/**
 * Resolve a YouTube channel reference typed by the user — @handle,
 * bare handle, youtube.com/@handle, /channel/UC..., /c/name,
 * /user/name or a raw UC id — to a channel preview object:
 * { youtube_channel_id, channelId, title, handle, description,
 *   thumbnail, subscriber_count, video_count, customUrl, source }
 *
 * Strategy:
 *  - YOUTUBE_API_KEY set: Data API channels?forHandle=/forUsername=/id=
 *    (1 quota unit; /c/name falls back to a customUrl search match).
 *    Gives subscriber/video counts. API failure falls through to the
 *    no-key path so preview keeps working if quota runs out.
 *  - No key: fetch the public channel page and read the channelId /
 *    og:title / og:image out of it; for a raw UC id the public RSS
 *    feed confirms the channel and gives its title. This is
 *    best-effort: YouTube may serve a consent/bot page to some hosts,
 *    in which case we return a clear error telling the user to set
 *    YOUTUBE_API_KEY or paste the UC... channel id. No counts here.
 *
 * Successful resolves are cached in-memory for 10 minutes.
 */
const { parseChannelInput } = require('./youtube');
const { parseRssFeed } = require('./ytSync');

const CACHE_MS = 10 * 60 * 1000;
const cache = new Map();

const fail = (status, message, code) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

const decodeEntities = (s) => String(s || '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
  .replace(/\\u0026/g, '&')
  .replace(/&amp;/g, '&')
  .trim();

function normalizeChannel({ id, title, handle, description, thumbnail, subscriberCount, videoCount, source }) {
  const cleanHandle = handle
    ? (String(handle).startsWith('@') ? String(handle) : `@${handle}`)
    : null;
  return {
    youtube_channel_id: id,
    channelId: id,
    title: title || cleanHandle || 'YouTube channel',
    handle: cleanHandle,
    customUrl: cleanHandle,
    description: description || '',
    thumbnail: thumbnail || null,
    subscriber_count: subscriberCount ?? null,
    subscriberCount: subscriberCount ?? null,
    video_count: videoCount ?? null,
    videoCount: videoCount ?? null,
    source,
  };
}

function channelFromApiItem(item, source = 'api') {
  const stats = item.statistics || {};
  const thumbs = item.snippet?.thumbnails || {};
  return normalizeChannel({
    id: item.id,
    title: item.snippet?.title || '',
    handle: item.snippet?.customUrl || null,
    description: item.snippet?.description || '',
    thumbnail: thumbs.medium?.url || thumbs.high?.url || thumbs.default?.url || null,
    subscriberCount: stats.hiddenSubscriberCount ? null
      : (stats.subscriberCount !== undefined ? Number(stats.subscriberCount) : null),
    videoCount: stats.videoCount !== undefined ? Number(stats.videoCount) : null,
    source,
  });
}

/* ---------------- Data API path ---------------- */
async function resolveViaApi(parsed, { fetchImpl, apiKey }) {
  const api = async (pathAndQuery) => {
    let r;
    try {
      r = await fetchImpl(`https://www.googleapis.com/youtube/v3/${pathAndQuery}&key=${apiKey}`);
    } catch { throw fail(502, 'Could not reach the YouTube API'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(502, data.error?.message || 'YouTube API error');
    return data;
  };
  const lookup = async (param) => {
    const data = await api(`channels?part=snippet,statistics,contentDetails&${param}`);
    return (data.items || [])[0] || null;
  };
  let item = null;
  if (parsed.kind === 'id') item = await lookup(`id=${encodeURIComponent(parsed.value)}`);
  else if (parsed.kind === 'handle') item = await lookup(`forHandle=${encodeURIComponent(parsed.value)}`);
  else if (parsed.kind === 'username') item = await lookup(`forUsername=${encodeURIComponent(parsed.value)}`);
  else {
    // /c/name legacy custom URL: often the handle, else match customUrl
    // among channel search results for the name.
    item = await lookup(`forHandle=${encodeURIComponent(`@${parsed.value}`)}`);
    if (!item) {
      const search = await api(
        `search?part=snippet&type=channel&maxResults=10&q=${encodeURIComponent(parsed.value)}`,
      );
      const ids = (search.items || []).map((i) => i.id?.channelId).filter(Boolean);
      if (ids.length) {
        const data = await api(
          `channels?part=snippet,statistics,contentDetails&id=${encodeURIComponent(ids.join(','))}`,
        );
        const wanted = parsed.value.toLowerCase();
        item = (data.items || []).find((c) => String(c.snippet?.customUrl || '')
          .replace(/^@/, '').toLowerCase() === wanted) || null;
      }
    }
  }
  if (!item) throw fail(404, 'YouTube channel not found — check the @handle or link', 'yt_not_found');
  return channelFromApiItem(item);
}

/* ---------------- no-key page / RSS path ---------------- */
const pageUrlFor = (parsed) => {
  if (parsed.kind === 'id') return `https://www.youtube.com/channel/${parsed.value}`;
  if (parsed.kind === 'handle') return `https://www.youtube.com/${parsed.value}`;
  if (parsed.kind === 'username') return `https://www.youtube.com/user/${parsed.value}`;
  return `https://www.youtube.com/c/${parsed.value}`;
};

const metaContent = (html, property) => {
  const m = new RegExp(
    `<meta[^>]+(?:property|name)="${property}"[^>]+content="([^"]*)"`, 'i',
  ).exec(html) || new RegExp(
    `<meta[^>]+content="([^"]*)"[^>]+(?:property|name)="${property}"`, 'i',
  ).exec(html);
  return m ? decodeEntities(m[1]) : '';
};

/** Pull channel id/title/avatar/handle out of a public channel page. */
function parseChannelPage(html, parsed) {
  const text = String(html || '');
  const idMatch = /"channelId":"(UC[\w-]{22})"/.exec(text)
    || /"externalId":"(UC[\w-]{22})"/.exec(text)
    || /youtube\.com\/channel\/(UC[\w-]{22})/.exec(text)
    || /feeds\/videos\.xml\?channel_id=(UC[\w-]{22})/.exec(text);
  const id = idMatch?.[1] || (parsed?.kind === 'id' ? parsed.value : null);
  if (!id) return null;
  let title = metaContent(text, 'og:title');
  // og:title is the channel name; strip a trailing " - YouTube".
  title = title.replace(/\s*-\s*YouTube\s*$/i, '');
  const handleMatch = /"vanityChannelUrl":"https?:\/\/(?:www\.)?youtube\.com\/(@[\w.-]+)"/.exec(text)
    || /youtube\.com\/(@[\w.-]{3,30})"/.exec(text);
  return normalizeChannel({
    id,
    title,
    handle: handleMatch?.[1] || (parsed?.kind === 'handle' ? parsed.value : null),
    description: metaContent(text, 'og:description'),
    thumbnail: metaContent(text, 'og:image') || null,
    source: 'page',
  });
}

async function fetchText(fetchImpl, url) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 15000) : null;
  try {
    const r = await fetchImpl(url, {
      ...(controller ? { signal: controller.signal } : {}),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; SetupBox/6.2; +https://setupbox-eight.vercel.app)',
        'Accept-Language': 'en-GB,en;q=0.9',
      },
    });
    return { ok: r.ok, status: r.status, text: await r.text().catch(() => '') };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function resolveWithoutKey(parsed, { fetchImpl }) {
  // Raw UC id: the RSS feed confirms the channel exists + gives title.
  if (parsed.kind === 'id') {
    const rss = await fetchText(fetchImpl,
      `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(parsed.value)}`)
      .catch(() => null);
    if (rss?.ok) {
      const { channelTitle, videos } = parseRssFeed(rss.text);
      return normalizeChannel({
        id: parsed.value,
        title: channelTitle || videos[0]?.channelTitle || '',
        handle: null,
        thumbnail: null,
        source: 'rss',
      });
    }
    if (rss && rss.status === 404) {
      throw fail(404, 'YouTube channel not found — check the channel id', 'yt_not_found');
    }
    // RSS unreachable: fall through to the channel page.
  }
  let page;
  try {
    page = await fetchText(fetchImpl, pageUrlFor(parsed));
  } catch {
    throw fail(502, 'Could not reach YouTube to look up that channel — try again in a moment');
  }
  if (page.status === 404) {
    throw fail(404, 'YouTube channel not found — check the @handle or link', 'yt_not_found');
  }
  const channel = page.ok ? parseChannelPage(page.text, parsed) : null;
  if (!channel) {
    throw fail(502,
      'YouTube did not return that channel page (it may be private, or blocking '
      + 'lookups from this server). Set YOUTUBE_API_KEY on the server for reliable '
      + '@handle lookup, or paste the UC... channel id instead.',
      'yt_lookup_blocked');
  }
  return channel;
}

/**
 * Resolve any accepted input to a channel preview.
 * Throws {status:400} invalid, {status:404} not found, {status:502} upstream.
 */
async function resolveYoutubeChannel(input, {
  fetchImpl = fetch,
  apiKey = process.env.YOUTUBE_API_KEY,
  useCache = true,
} = {}) {
  const parsed = parseChannelInput(input);
  if (!parsed) {
    throw fail(400,
      'Enter a YouTube @handle (e.g. @MrBeast), a channel link '
      + '(youtube.com/@handle or youtube.com/channel/UC...) or a UC... channel id',
      'yt_invalid_input');
  }
  const cacheKey = `${parsed.kind}:${parsed.value.toLowerCase()}`;
  if (useCache) {
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.channel;
  }
  let channel;
  if (apiKey) {
    try {
      channel = await resolveViaApi(parsed, { fetchImpl, apiKey });
    } catch (e) {
      if (e.status === 404) throw e; // genuinely not found
      channel = await resolveWithoutKey(parsed, { fetchImpl });
    }
  } else {
    channel = await resolveWithoutKey(parsed, { fetchImpl });
  }
  if (useCache) {
    cache.set(cacheKey, { at: Date.now(), channel });
    if (cache.size > 200) cache.delete(cache.keys().next().value);
  }
  return channel;
}

module.exports = {
  resolveYoutubeChannel, parseChannelPage, channelFromApiItem,
  _clearResolveCache: () => cache.clear(),
};
