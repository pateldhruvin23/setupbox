'use strict';
/**
 * v6.2 tests: direct YouTube @handle auto-sync entry.
 * Parser formats, resolver (mocked Data API + no-key page/RSS fallback),
 * and HTTP integration for create-channel-with-sync and
 * add-to-existing-channel (UC id input, so no live YouTube dependency:
 * the initial sync may warn offline, the follow must still save).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const { parseChannelInput } = require('../src/youtube');
const {
  resolveYoutubeChannel, parseChannelPage, _clearResolveCache,
} = require('../src/ytResolve');

const UC = 'UC1234567890123456789012'; // unit mocks only
const REAL_UC = 'UCBR8-60-B28hp2BmDPdntcQ'; // official YouTube channel (RSS)

test('parser: every accepted @handle / URL / id format', () => {
  const cases = [
    ['@MrBeast', { kind: 'handle', value: '@MrBeast' }],
    ['MrBeast', { kind: 'handle', value: '@MrBeast' }],
    ['  @some.channel-1  ', { kind: 'handle', value: '@some.channel-1' }],
    ['youtube.com/@MrBeast', { kind: 'handle', value: '@MrBeast' }],
    ['https://www.youtube.com/@MrBeast/videos', { kind: 'handle', value: '@MrBeast' }],
    ['https://m.youtube.com/@MrBeast?si=xyz', { kind: 'handle', value: '@MrBeast' }],
    [`https://www.youtube.com/channel/${UC}`, { kind: 'id', value: UC }],
    [`youtube.com/channel/${UC}/about`, { kind: 'id', value: UC }],
    [UC, { kind: 'id', value: UC }],
    ['https://www.youtube.com/c/MrBeast6000', { kind: 'custom', value: 'MrBeast6000' }],
    ['https://www.youtube.com/user/legacyname', { kind: 'username', value: 'legacyname' }],
  ];
  for (const [input, expected] of cases) {
    assert.deepEqual(parseChannelInput(input), expected, input);
  }
  for (const bad of ['', '   ', '@ab', 'not a handle!', 'https://example.com/@x',
    'youtube.com/watch?v=abcdefghijk', '@', '@x', 'a b']) {
    assert.equal(parseChannelInput(bad), null, JSON.stringify(bad));
  }
});

test('resolver: Data API forHandle gives preview with counts', async () => {
  _clearResolveCache();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    assert.match(url, /channels\?part=snippet,statistics,contentDetails&forHandle=%40MrBeast/);
    return {
      ok: true, status: 200,
      json: async () => ({
        items: [{
          id: UC,
          snippet: {
            title: 'MrBeast', customUrl: '@MrBeast', description: 'Hi',
            thumbnails: { medium: { url: 'https://img/avatar.jpg' } },
          },
          statistics: { subscriberCount: '300000000', videoCount: '800' },
        }],
      }),
      text: async () => '',
    };
  };
  const channel = await resolveYoutubeChannel('MrBeast', { fetchImpl, apiKey: 'test-key' });
  assert.equal(channel.youtube_channel_id, UC);
  assert.equal(channel.title, 'MrBeast');
  assert.equal(channel.handle, '@MrBeast');
  assert.equal(channel.thumbnail, 'https://img/avatar.jpg');
  assert.equal(channel.subscriberCount, 300000000);
  assert.equal(channel.videoCount, 800);
  assert.equal(channel.source, 'api');
  // Cached: a second resolve of the same handle makes no new call.
  await resolveYoutubeChannel('@mrbeast', { fetchImpl, apiKey: 'test-key' });
  assert.equal(calls.length, 1);
});

test('resolver: API not-found is 404, invalid input is 400', async () => {
  _clearResolveCache();
  const empty = async () => ({
    ok: true, status: 200, json: async () => ({ items: [] }), text: async () => '',
  });
  await assert.rejects(
    resolveYoutubeChannel('@nope-not-real', { fetchImpl: empty, apiKey: 'k' }),
    (e) => e.status === 404 && /not found/i.test(e.message),
  );
  await assert.rejects(
    resolveYoutubeChannel('not a handle!', { fetchImpl: empty, apiKey: 'k' }),
    (e) => e.status === 400 && e.code === 'yt_invalid_input',
  );
});

test('resolver: no-key fallback parses the public channel page', async () => {
  _clearResolveCache();
  const html = `<html><head>
    <meta property="og:title" content="Some Channel - YouTube">
    <meta property="og:description" content="Daily videos &amp; more">
    <meta property="og:image" content="https://yt3.example/avatar.jpg">
    </head><body><script>var ytInitialData = {"channelId":"${UC}",
    "vanityChannelUrl":"https://www.youtube.com/@SomeChannel"};</script></body></html>`;
  const fetchImpl = async (url) => {
    assert.equal(url, 'https://www.youtube.com/@SomeChannel');
    return { ok: true, status: 200, text: async () => html, json: async () => ({}) };
  };
  const channel = await resolveYoutubeChannel('@SomeChannel', { fetchImpl, apiKey: '' });
  assert.equal(channel.youtube_channel_id, UC);
  assert.equal(channel.title, 'Some Channel');
  assert.equal(channel.handle, '@SomeChannel');
  assert.equal(channel.thumbnail, 'https://yt3.example/avatar.jpg');
  assert.equal(channel.subscriberCount, null); // no counts without the API
  assert.equal(channel.source, 'page');
  assert.equal(parseChannelPage('<html>consent wall</html>', { kind: 'handle', value: '@x' }), null);
});

test('resolver: no-key UC id confirms via RSS; blocked page errors clearly', async () => {
  _clearResolveCache();
  const rss = `<feed><title>RSS Channel</title><entry>
    <yt:videoId>aaaaaaaaaaa</yt:videoId><title>Hi</title>
    <published>2026-12-22T10:00:00+00:00</published></entry></feed>`;
  const byId = await resolveYoutubeChannel(UC, {
    apiKey: '',
    fetchImpl: async (url) => {
      assert.match(url, /feeds\/videos\.xml\?channel_id=/);
      return { ok: true, status: 200, text: async () => rss, json: async () => ({}) };
    },
  });
  assert.equal(byId.title, 'RSS Channel');
  assert.equal(byId.source, 'rss');

  _clearResolveCache();
  await assert.rejects(
    resolveYoutubeChannel('@Blocked', {
      apiKey: '',
      fetchImpl: async () => ({
        ok: true, status: 200, text: async () => '<html>Before you continue</html>',
        json: async () => ({}),
      }),
    }),
    (e) => e.status === 502 && /YOUTUBE_API_KEY/.test(e.message),
  );
  _clearResolveCache();
  await assert.rejects(
    resolveYoutubeChannel('@Gone', {
      apiKey: '',
      fetchImpl: async () => ({
        ok: false, status: 404, text: async () => '', json: async () => ({}),
      }),
    }),
    (e) => e.status === 404,
  );
});

async function waitForHealth(base, child) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})`);
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return r.json();
    } catch { /* not up yet */ }
    await new Promise((resolve) => { setTimeout(resolve, 200); });
  }
  throw new Error('server did not start in time');
}

test('integration: create-with-sync, add-by-input, duplicate, invalid, unverified', async (t) => {
  const port = 5300 + Math.floor(Math.random() * 400);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: {
      ...process.env, PORT: String(port), DATABASE_URL: '',
      YOUTUBE_API_KEY: '', APP_URL: 'http://localhost:5173',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill('SIGKILL'); });
  await waitForHealth(base, child);
  const call = async (method, url, { token, body } = {}) => {
    const r = await fetch(`${base}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await r.json().catch(() => null);
    return { status: r.status, json };
  };

  const login = await call('POST', '/api/auth/login', {
    body: { email: 'demo@example.com', password: 'demo1234' },
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  const token = login.json.token;

  // Invalid @handle on create: 400 and NO channel left behind.
  const before = await call('GET', '/api/channels', { token });
  const badCreate = await call('POST', '/api/channels', {
    token,
    body: { name: 'Bad Sync', autoSync: { input: 'not a handle!' } },
  });
  assert.equal(badCreate.status, 400);
  assert.equal(badCreate.json.code, 'yt_invalid_input');
  const afterBad = await call('GET', '/api/channels', { token });
  assert.equal(afterBad.json.channels.length, before.json.channels.length);

  // Create channel + auto-sync in one go (UC id input; initial sync may
  // warn when YouTube is unreachable from the sandbox — follow saves).
  const created = await call('POST', '/api/channels', {
    token,
    body: {
      name: 'Synced From Create',
      autoSync: { input: REAL_UC, includeLatest: 5, position: 'end', skipShorts: true },
    },
  });
  if (created.status === 502) {
    // YouTube unreachable/blocking from this sandbox: resolve must fail
    // cleanly and leave no channel behind; unit tests cover success.
    assert.equal(created.json.code, 'yt_lookup_blocked');
    const after = await call('GET', '/api/channels', { token });
    assert.equal(after.json.channels.length, before.json.channels.length);
    t.skip('YouTube unreachable from sandbox for live resolve');
    return;
  }
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.ok(created.json.follow, 'follow returned');
  assert.equal(created.json.follow.youtubeChannelId, REAL_UC);
  const channelId = created.json.channel.id;

  const follows = await call('GET', `/api/channels/${channelId}/youtube-follows`, { token });
  assert.equal(follows.json.follows.length, 1);

  // Same channel again via direct input: friendly duplicate 409.
  const dup = await call('POST', `/api/channels/${channelId}/youtube-follows`, {
    token, body: { input: `https://www.youtube.com/channel/${REAL_UC}` },
  });
  assert.equal(dup.status, 409);
  assert.match(dup.json.error, /already auto-syncing/);

  // Add to an existing channel via direct input (different UC id).
  const plain = await call('POST', '/api/channels', { token, body: { name: 'Plain' } });
  assert.equal(plain.status, 201);
  const added = await call('POST', `/api/channels/${plain.json.channel.id}/youtube-follows`, {
    token, body: { input: REAL_UC, includeLatest: 0 },
  });
  assert.equal(added.status, 201, JSON.stringify(added.json));
  assert.equal(added.json.follow.youtubeChannelId, REAL_UC);

  // Invalid direct input on existing channel: 400, no follow created.
  const badAdd = await call('POST', `/api/channels/${plain.json.channel.id}/youtube-follows`, {
    token, body: { input: '!!!' },
  });
  assert.equal(badAdd.status, 400);

  // Resolve endpoint validates input without needing an API key.
  const badResolve = await call('GET', '/api/youtube/resolve-channel?input=!!!', { token });
  assert.equal(badResolve.status, 400);

  // Unverified accounts cannot start auto-sync (same gate as sharing).
  const reg = await call('POST', '/api/auth/register', {
    body: { email: 'newbie@example.com', name: 'Newbie', password: 'newbie1234', agreeTerms: true, },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.json));
  const gated = await call('POST', '/api/channels', {
    token: reg.json.token,
    body: { name: 'Gated', autoSync: { input: REAL_UC } },
  });
  assert.equal(gated.status, 403);
  assert.equal(gated.json.code, 'uploader_required'); // v10: Studio gate first
});
