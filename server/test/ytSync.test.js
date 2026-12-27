'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  syncIntervalMinutes, normalizeFollowSettings, classifyVideo,
  filterDecision, selectNewVideos, orderBatch, parseRssFeed,
  parseApiUploads, fetchLatestUploads, createSyncEngine,
} = require('../src/ytSync');

const vid = (videoId, publishedAt, extra = {}) => ({
  videoId, title: `Video ${videoId}`, publishedAt,
  thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
  durationSec: 600, ...extra,
});
const settings = normalizeFollowSettings({});

test('sync interval: saver default 60, DB_SAVER=0 restores 15, clamps min 5', () => {
  // v10.2 quota-saver: hourly checks let Neon scale to zero.
  assert.equal(syncIntervalMinutes({}), 60);
  assert.equal(syncIntervalMinutes({ DB_SAVER: '0' }), 15);
  assert.equal(syncIntervalMinutes({ YT_SYNC_MINUTES: '1' }), 5);
  assert.equal(syncIntervalMinutes({ YT_SYNC_MINUTES: '30' }), 30);
  assert.equal(syncIntervalMinutes({ YT_SYNC_MINUTES: 'junk' }), 60);
});

test('settings validation accepts spec options and rejects others', () => {
  const s = normalizeFollowSettings({
    position: 'beginning', includeLatest: 10, maxShows: 50, skipPremieres: true,
  });
  assert.equal(s.position, 'beginning');
  assert.equal(s.includeLatest, 10);
  assert.equal(s.maxShows, 50);
  assert.equal(s.skipShorts, true);
  assert.throws(() => normalizeFollowSettings({ includeLatest: 7 }), /0, 5, 10 or 25/);
  assert.throws(() => normalizeFollowSettings({ maxShows: 10 }), /none, 50 or 100/);
  assert.throws(() => normalizeFollowSettings({ position: 'middle' }), /beginning or end/);
  assert.equal(normalizeFollowSettings({ max_shows: 'none' }).maxShows, null);
});

test('RSS parser reads ids, titles, thumbnails, entities and CDATA', () => {
  const xml = `<?xml version="1.0"?><feed>
    <title>Tom &amp; Jerry Channel</title>
    <entry><yt:videoId>abcdefghijk</yt:videoId><yt:channelId>UC1234567890123456789012</yt:channelId>
      <title><![CDATA[New &amp; shiny <video>]]></title>
      <published>2026-12-22T10:00:00+00:00</published>
      <author><name>Tom &amp; Jerry</name></author>
      <media:group><media:thumbnail url="https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"/></media:group>
    </entry>
    <entry><yt:videoId>bad</yt:videoId><title>Skip me</title></entry>
  </feed>`;
  const { channelTitle, videos } = parseRssFeed(xml);
  assert.equal(channelTitle, 'Tom & Jerry Channel');
  assert.equal(videos.length, 1);
  assert.equal(videos[0].videoId, 'abcdefghijk');
  assert.equal(videos[0].title, 'New & shiny <video>');
  assert.equal(videos[0].publishedAt, '2026-12-22T10:00:00+00:00');
  assert.match(videos[0].thumbnail, /hqdefault/);
  assert.equal(videos[0].durationSec, null);
});

test('API uploads parser merges duration and live state, drops deleted', () => {
  const videos = parseApiUploads([
    { contentDetails: { videoId: 'aaaaaaaaaaa', videoPublishedAt: '2026-12-22T09:00:00Z' },
      snippet: { title: 'Live now', videoOwnerChannelId: 'UCx', thumbnails: {} } },
    { contentDetails: { videoId: 'bbbbbbbbbbb' }, snippet: { title: 'Deleted video' } },
  ], [
    { id: 'aaaaaaaaaaa', snippet: { title: 'Live now', liveBroadcastContent: 'live' },
      contentDetails: { duration: 'PT0S' },
      liveStreamingDetails: { actualStartTime: '2026-12-22T09:00:00Z' } },
  ]);
  assert.equal(videos.length, 1);
  assert.equal(classifyVideo(videos[0]), 'live');
});

test('classification and filter decisions: shorts, live, premiere held', () => {
  assert.equal(classifyVideo(vid('a', null, { durationSec: 45 })), 'short');
  assert.equal(classifyVideo(vid('a', null, { durationSec: null, title: 'Wow #shorts' })), 'short');
  assert.equal(classifyVideo(vid('a', null, { liveBroadcastContent: 'upcoming' })), 'premiere');
  assert.deepEqual(
    filterDecision(vid('a', null, { durationSec: 30 }), settings),
    { action: 'skip', terminal: true, reason: 'short' },
  );
  assert.deepEqual(
    filterDecision(vid('a', null, { liveBroadcastContent: 'live' }), settings),
    { action: 'skip', terminal: false, reason: 'live' },
  );
  const skipPremieres = normalizeFollowSettings({ skipPremieres: true });
  // Premiere finished -> now a normal video, still skipped for good.
  assert.deepEqual(
    filterDecision(vid('a', null), skipPremieres, 'premiere'),
    { action: 'skip', terminal: true, reason: 'premiere' },
  );
  // Live stream ended -> added as a normal video.
  assert.equal(filterDecision(vid('a', null), settings, 'live').action, 'add');
});

test('selection dedupes by id (same timestamp), seen and existing', () => {
  const t = '2026-12-22T10:00:00Z';
  const videos = [vid('aaaaaaaaaaa', t), vid('bbbbbbbbbbb', t), vid('ccccccccccc', t)];
  const first = selectNewVideos({ videos, settings, existingVideoIds: ['bbbbbbbbbbb'] });
  assert.deepEqual(first.toAdd.map((v) => v.videoId).sort(), ['aaaaaaaaaaa', 'ccccccccccc']);
  const second = selectNewVideos({ videos, settings, seenIds: first.seenIds });
  assert.equal(second.toAdd.length, 0); // deleted auto shows never re-add
});

test('initial import adds latest N passing filters and baselines the rest', () => {
  const videos = [
    vid('aaaaaaaaaaa', '2026-12-22T12:00:00Z', { durationSec: 30 }), // short, skipped
    vid('bbbbbbbbbbb', '2026-12-22T11:00:00Z'),
    vid('ccccccccccc', '2026-12-22T10:00:00Z'),
    vid('ddddddddddd', '2026-12-22T09:00:00Z'),
  ];
  const sel = selectNewVideos({ videos, settings, includeLatest: 2 });
  assert.deepEqual(sel.toAdd.map((v) => v.videoId), ['bbbbbbbbbbb', 'ccccccccccc']);
  const later = selectNewVideos({ videos, settings, seenIds: sel.seenIds, held: sel.held });
  assert.equal(later.toAdd.length, 0); // back catalogue stays out
  const none = selectNewVideos({ videos, settings, includeLatest: 0 });
  assert.equal(none.toAdd.length, 0);
});

test('batch order: end chronological, beginning newest first', () => {
  const videos = [vid('bbbbbbbbbbb', '2026-12-22T11:00:00Z'), vid('aaaaaaaaaaa', '2026-12-22T10:00:00Z')];
  assert.deepEqual(orderBatch(videos, 'end').map((v) => v.videoId), ['aaaaaaaaaaa', 'bbbbbbbbbbb']);
  assert.deepEqual(orderBatch(videos, 'beginning').map((v) => v.videoId), ['bbbbbbbbbbb', 'aaaaaaaaaaa']);
});

test('fetchLatestUploads uses API uploads playlist when keyed', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const json = url.includes('/channels?')
      ? { items: [{ snippet: { title: 'Chan', thumbnails: { medium: { url: 'https://img/c.jpg' } } },
          contentDetails: { relatedPlaylists: { uploads: 'UUuploads' } } }] }
      : url.includes('/playlistItems?')
        ? { items: [{ contentDetails: { videoId: 'aaaaaaaaaaa', videoPublishedAt: '2026-12-22T10:00:00Z' },
            snippet: { title: 'New', thumbnails: {} } }] }
        : { items: [{ id: 'aaaaaaaaaaa', snippet: { title: 'New', liveBroadcastContent: 'none' },
            contentDetails: { duration: 'PT10M' } }] };
    return { ok: true, status: 200, json: async () => json, text: async () => '' };
  };
  const follow = { youtubeChannelId: 'UC1234567890123456789012', youtubeTitle: '', youtubeThumbnail: '' };
  const result = await fetchLatestUploads(follow, { fetchImpl, apiKey: 'test-key' });
  assert.equal(result.source, 'api');
  assert.equal(result.uploadsPlaylistId, 'UUuploads');
  assert.equal(result.videos[0].durationSec, 600);
  assert.equal(calls.length, 3);
  // Cached uploads playlist: next check skips the channels call (2 units).
  calls.length = 0;
  await fetchLatestUploads({ ...follow, uploadsPlaylistId: 'UUuploads' }, { fetchImpl, apiKey: 'test-key' });
  assert.equal(calls.length, 2);
});

test('fetchLatestUploads falls back to RSS without a key or on API failure', async () => {
  const rss = `<feed><title>Chan</title><entry>
    <yt:videoId>aaaaaaaaaaa</yt:videoId><title>Hi</title>
    <published>2026-12-22T10:00:00+00:00</published></entry></feed>`;
  const noKey = await fetchLatestUploads(
    { youtubeChannelId: 'UC1234567890123456789012' },
    { apiKey: '', fetchImpl: async () => ({ ok: true, status: 200, text: async () => rss }) },
  );
  assert.equal(noKey.source, 'rss');
  assert.equal(noKey.videos.length, 1);

  const apiDown = await fetchLatestUploads(
    { youtubeChannelId: 'UC1234567890123456789012', uploadsPlaylistId: 'UUx' },
    {
      apiKey: 'bad',
      fetchImpl: async (url) => (url.includes('googleapis')
        ? { ok: false, status: 403, json: async () => ({ error: { message: 'quota' } }) }
        : { ok: true, status: 200, text: async () => rss }),
    },
  );
  assert.equal(apiDown.source, 'rss');
  assert.equal(apiDown.apiError, 'quota');
});

test('engine: initial import, new upload only, no re-add, prune cap', async () => {
  delete process.env.DATABASE_URL;
  const { createStore } = require('../src/store');
  const store = createStore();
  await store.init();
  const user = await store.createUser({ email: 'a@example.com', name: 'A', passwordHash: 'x', emailVerified: true });
  const channel = await store.createChannel({ ownerId: user.id, name: 'TV', description: '' });
  const manual = await store.createShow({
    channelId: channel.id, title: 'Manual', youtubeVideoId: 'manualmanua',
    youtubeUrl: '', sortOrder: 0,
  });
  let feed = [
    vid('bbbbbbbbbbb', '2026-12-22T11:00:00Z'),
    vid('aaaaaaaaaaa', '2026-12-22T10:00:00Z'),
  ];
  const events = [];
  const engine = createSyncEngine({
    store,
    fetchUploads: async () => ({
      videos: feed, channelTitle: 'Chan', channelThumbnail: '', uploadsPlaylistId: 'UUx', source: 'api',
    }),
    onAdded: async (e) => events.push(e),
    log: { error: () => {} },
  });
  let follow = await store.createYoutubeFollow({
    channelId: channel.id, ownerId: user.id,
    youtubeChannelId: 'UC1234567890123456789012', youtubeTitle: 'Chan',
    ...normalizeFollowSettings({ includeLatest: 5, maxShows: 50 }),
  });
  let result = await engine.syncFollow(follow, { includeLatest: 1 });
  assert.equal(result.added.length, 1);
  assert.equal(result.added[0].youtubeVideoId, 'bbbbbbbbbbb');
  assert.equal(result.added[0].autoFollowId, follow.id);
  follow = result.follow;
  assert.ok(follow.lastCheckedAt && follow.lastAddedAt);

  // Same feed again: nothing new (older video was baselined).
  result = await engine.syncFollow(follow);
  assert.equal(result.added.length, 0);
  follow = result.follow;

  // A brand-new upload appears: only that one is added, event fires.
  feed = [vid('ccccccccccc', '2026-12-22T12:00:00Z'), ...feed];
  result = await engine.syncFollow(follow);
  assert.deepEqual(result.added.map((x) => x.youtubeVideoId), ['ccccccccccc']);
  assert.equal(events.at(-1).initial, false);
  follow = result.follow;

  // Deleting the auto-added show does not re-add it next check.
  const addedShow = (await store.listShows(channel.id))
    .find((x) => x.youtubeVideoId === 'ccccccccccc');
  await store.deleteShow(addedShow.id);
  result = await engine.syncFollow(follow);
  assert.equal(result.added.length, 0);
  follow = result.follow;

  // Prune: cap 2 with manual + auto shows -> oldest auto pruned, manual kept.
  follow = await store.updateYoutubeFollow(follow.id, { maxShows: 2 });
  feed = [vid('ddddddddddd', '2026-12-22T13:00:00Z'), ...feed];
  result = await engine.syncFollow(follow);
  assert.equal(result.added.length, 1);
  const shows = await store.listShows(channel.id);
  assert.equal(shows.length, 2);
  assert.ok(shows.some((x) => x.id === manual.id));
  assert.ok(shows.some((x) => x.youtubeVideoId === 'ddddddddddd'));
});

test('engine: beginning position puts newest first; fetch error recorded', async () => {
  delete process.env.DATABASE_URL;
  const { createStore } = require('../src/store');
  const store = createStore();
  await store.init();
  const user = await store.createUser({ email: 'b@example.com', name: 'B', passwordHash: 'x', emailVerified: true });
  const channel = await store.createChannel({ ownerId: user.id, name: 'TV2', description: '' });
  await store.createShow({ channelId: channel.id, title: 'Old', youtubeVideoId: 'oldoldoldol', sortOrder: 0 });
  const engine = createSyncEngine({
    store,
    fetchUploads: async () => ({
      videos: [vid('bbbbbbbbbbb', '2026-12-22T11:00:00Z'), vid('aaaaaaaaaaa', '2026-12-22T10:00:00Z')],
      channelTitle: 'Chan', channelThumbnail: '', uploadsPlaylistId: null, source: 'rss',
    }),
    log: { error: () => {} },
  });
  const follow = await store.createYoutubeFollow({
    channelId: channel.id, ownerId: user.id,
    youtubeChannelId: 'UC1234567890123456789012', youtubeTitle: 'Chan',
    ...normalizeFollowSettings({ position: 'beginning', includeLatest: 5 }),
  });
  const result = await engine.syncFollow(follow, { includeLatest: 2 });
  assert.equal(result.added.length, 2);
  const shows = await store.listShows(channel.id);
  assert.deepEqual(shows.map((x) => x.youtubeVideoId),
    ['bbbbbbbbbbb', 'aaaaaaaaaaa', 'oldoldoldol']);

  const failing = createSyncEngine({
    store,
    fetchUploads: async () => { throw new Error('feed down'); },
    log: { error: () => {} },
  });
  const failed = await failing.syncFollow(result.follow);
  assert.equal(failed.error, 'feed down');
  assert.equal(failed.follow.lastError, 'feed down');
});
