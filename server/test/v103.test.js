'use strict';
/** v10.3 tests: AWS-ready container/Amplify/CORS + S3/R2 media offload. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const { makeOriginChecker } = require('../src/cors');
const { hostingInfo } = require('../src/hosting');
const mediaStorage = require('../src/mediaStorage');

const bigPng = `data:image/png;base64,${Buffer.alloc(4096, 7).toString('base64')}`;

function setS3Env(extra = {}) {
  Object.assign(process.env, {
    MEDIA_S3_BUCKET: 'setupbox-media-test',
    MEDIA_S3_REGION: 'eu-west-2',
    MEDIA_S3_ACCESS_KEY_ID: 'AKIATESTEXAMPLE',
    MEDIA_S3_SECRET_ACCESS_KEY: 'test-secret-not-real',
    ...extra,
  });
}
function clearS3Env() {
  for (const k of Object.keys(process.env)) {
    if (k.startsWith('MEDIA_S3_')) delete process.env[k];
  }
  mediaStorage._setFetchForTest(null);
}

test('cors: v11.4 blanket Amplify removed, exact origins only', () => {
  const check = makeOriginChecker({ CLIENT_ORIGIN: 'https://telnexa.example.com' });
  assert.equal(check('https://main.d123abc.amplifyapp.com'), false);
  assert.equal(check('https://d123abc.amplifyapp.com'), false);
  assert.equal(check('https://telnexa.example.com'), true);
  assert.equal(check('https://www.telnexa.example.com'), true);
  assert.equal(check('https://evilamplifyapp.com'), false);
  assert.equal(check('https://amplifyapp.com.evil.example'), false);
  assert.equal(check('https://main.d123abc.amplifyapp.com.evil.example'), false);
  assert.equal(check('https://unrelated.example.org'), false);
});

test('hosting: explicit, AWS sniffing, render, local', () => {
  assert.equal(hostingInfo({ HOSTING: 'aws', AWS_REGION: 'eu-west-2' }).provider, 'aws');
  assert.equal(hostingInfo({ HOSTING: 'aws', AWS_REGION: 'eu-west-2' }).region, 'eu-west-2');
  assert.equal(hostingInfo({ ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/x' }).provider, 'aws');
  assert.equal(hostingInfo({ RENDER_EXTERNAL_URL: 'https://x.onrender.com' }).provider, 'render');
  assert.equal(hostingInfo({}).provider, 'local');
});

test('media storage: unconfigured is a no-op (fallback behaviour)', async () => {
  clearS3Env();
  assert.equal(mediaStorage.configured(), false);
  assert.equal(mediaStorage.status().provider, 'database');
  assert.equal(await mediaStorage.maybeStoreDataUrl(bigPng, 'channels'), bigPng);
  const record = { logoUrl: bigPng };
  assert.equal(await mediaStorage.offloadDeep(record, 'channels'), record);
});

test('media storage: S3 PUT is SigV4-signed and DB keeps only the link', async () => {
  setS3Env();
  const calls = [];
  mediaStorage._setFetchForTest(async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, status: 200, text: async () => '' };
  });
  try {
    assert.equal(mediaStorage.status().provider, 'aws-s3');
    const link = await mediaStorage.maybeStoreDataUrl(bigPng, 'channels');
    assert.match(link, /^https:\/\/setupbox-media-test\.s3\.eu-west-2\.amazonaws\.com\/setupbox\/channels\/[a-f0-9]{24}\.png$/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].opts.method, 'PUT');
    assert.match(calls[0].opts.headers.Authorization,
      /^AWS4-HMAC-SHA256 Credential=AKIATESTEXAMPLE\/\d{8}\/eu-west-2\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[a-f0-9]{64}$/);
    assert.equal(calls[0].opts.headers['content-type'], 'image/png');
    // Tiny inline assets and plain links pass through untouched.
    assert.equal(await mediaStorage.maybeStoreDataUrl('data:image/svg+xml,<svg/>', 'x'),
      'data:image/svg+xml,<svg/>');
    assert.equal(await mediaStorage.maybeStoreDataUrl('https://example.com/a.png', 'x'),
      'https://example.com/a.png');
    // Deep offload covers nested generic records (banners/chat/files).
    const out = await mediaStorage.offloadDeep(
      { banner: { imageUrl: bigPng }, list: [{ posterUrl: bigPng }] }, 'staff');
    assert.match(out.banner.imageUrl, /\/setupbox\/staff\//);
    assert.match(out.list[0].posterUrl, /\/setupbox\/staff\//);
  } finally { clearS3Env(); }
});

test('media storage: R2 endpoint uses path style + auto region + public base', async () => {
  setS3Env({
    MEDIA_S3_ENDPOINT: 'https://acct123.r2.cloudflarestorage.com',
    MEDIA_S3_PUBLIC_BASE_URL: 'https://media.example.com',
  });
  const calls = [];
  mediaStorage._setFetchForTest(async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, status: 200, text: async () => '' };
  });
  try {
    assert.equal(mediaStorage.status().provider, 'cloudflare-r2');
    const link = await mediaStorage.maybeStoreDataUrl(bigPng, 'shows');
    assert.match(link, /^https:\/\/media\.example\.com\/setupbox\/shows\/[a-f0-9]{24}\.png$/);
    assert.match(calls[0].url,
      /^https:\/\/acct123\.r2\.cloudflarestorage\.com\/setupbox-media-test\/setupbox\/shows\//);
    assert.match(calls[0].opts.headers.Authorization, /\/auto\/s3\/aws4_request/);
  } finally { clearS3Env(); }
});

test('media storage: configured-but-failing upload is a friendly 502, no silent DB bloat', async () => {
  setS3Env();
  mediaStorage._setFetchForTest(async () => (
    { ok: false, status: 403, text: async () => 'AccessDenied' }));
  try {
    await assert.rejects(
      () => mediaStorage.maybeStoreDataUrl(bigPng, 'channels'),
      (e) => e.status === 502 && e.code === 'media_storage_failed' && /MEDIA_S3|bucket/i.test(e.message),
    );
  } finally { clearS3Env(); }
});

test('store wrapper: createChannel offloads logo when S3 configured', async () => {
  setS3Env();
  mediaStorage._setFetchForTest(async () => ({ ok: true, status: 200, text: async () => '' }));
  try {
    delete require.cache[require.resolve('../src/store')];
    const { createStore } = require('../src/store');
    const store = createStore();
    await store.init();
    const ch = await store.createChannel({
      name: 'AWS Test', ownerId: 'u1', logoUrl: bigPng, isPublic: false,
    });
    assert.match(ch.logoUrl, /^https:\/\/setupbox-media-test\.s3\.eu-west-2\.amazonaws\.com\//);
    assert.ok(!ch.logoUrl.startsWith('data:'));
  } finally {
    clearS3Env();
    delete require.cache[require.resolve('../src/store')];
  }
});

test('deploy files: Dockerfile, amplify.yml, aws guide present and sane', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'server', 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /FROM node:22-alpine/);
  assert.match(dockerfile, /USER setupbox/);
  assert.match(dockerfile, /HEALTHCHECK[\s\S]*\/api\/ping/);
  assert.match(dockerfile, /npm ci --omit=dev/);
  assert.ok(!/COPY \.env/.test(dockerfile), 'never copy real env into image');
  const amplify = fs.readFileSync(path.join(root, 'amplify.yml'), 'utf8');
  assert.match(amplify, /appRoot: client/);
  assert.match(amplify, /npm run build/);
  assert.match(amplify, /baseDirectory: dist/);
  const guide = fs.readFileSync(path.join(root, 'aws', 'README.md'), 'utf8');
  assert.match(guide, /settings\.aws\.com\/projects/);
  assert.match(guide, /App Runner is closed to new customers/);
  assert.match(guide, /Lightsail/);
  assert.match(guide, /spend limit/i);
  assert.match(guide, /Rollback to Render/);
  JSON.parse(fs.readFileSync(
    path.join(root, 'aws', 'lightsail-containers.example.json'), 'utf8'));
  // v10.3.1: GitHub Actions publishes the public GHCR image Lightsail
  // pulls — no local Docker/AWS keys. Keep-alive workflow untouched.
  const wf = fs.readFileSync(
    path.join(root, '.github', 'workflows', 'docker-image.yml'), 'utf8');
  assert.match(wf, /branches: \[main\]/);
  assert.match(wf, /"server\/\*\*"/);
  assert.match(wf, /workflow_dispatch/);
  assert.match(wf, /packages: write/);
  assert.match(wf, /contents: read/);
  assert.match(wf, /docker\/login-action@v3/);
  assert.match(wf, /registry: ghcr\.io/);
  assert.match(wf, /password: \$\{\{ secrets\.GITHUB_TOKEN \}\}/);
  assert.match(wf, /docker\/build-push-action@v6/);
  assert.match(wf, /context: \.\/server/);
  assert.match(wf, /platforms: linux\/amd64/);
  assert.match(wf, /ghcr\.io\/pateldhruvin23\/setupbox-server:latest/);
  assert.match(wf, /ghcr\.io\/pateldhruvin23\/setupbox-server:sha-\$\{\{ github\.sha \}\}/);
  // v11.4.6 auto-deploy: AWS keys come from GitHub secrets only.
  assert.match(wf, /secrets\.AWS_ACCESS_KEY_ID/);
  assert.ok(!/AKIA[0-9A-Z]{16}/.test(wf), 'no AWS key values in workflow');
  assert.match(guide, /ghcr\.io\/pateldhruvin23\/setupbox-server:latest/);
  assert.match(guide, /Change visibility/);
  assert.match(guide, /setupbox-server\.yfjtr8xpwn01j\.eu-west-2\.cs\.amazonlightsail\.com/);
  const keepAlive = fs.readFileSync(
    path.join(root, '.github', 'workflows', 'keep-alive.yml'), 'utf8');
  assert.match(keepAlive, /Keep backend awake/);
});

/* Boot the real server in demo mode with HOSTING=aws and check health. */
test('health: version 10.3.1, hosting aws, mediaStorage reported', async () => {
  const port = 6900 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: {
      ...process.env, PORT: String(port), HOSTING: 'aws', AWS_REGION: 'eu-west-2',
      DATABASE_URL: '', CLIENT_ORIGIN: 'https://main.d123abc.amplifyapp.com',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  try {
    let health = null;
    for (let i = 0; i < 60 && !health; i += 1) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (res.ok) health = await res.json();
      } catch { /* not up yet */ }
      if (!health) await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(health, `server did not come up: ${log.slice(-500)}`);
    assert.equal(health.version, '11.4.6');
    assert.equal(health.hosting.provider, 'aws');
    assert.equal(health.hosting.region, 'eu-west-2');
    assert.equal(health.mediaStorage.configured, false);
    assert.equal(health.features.awsReady, true);
    const ping = await fetch(`http://127.0.0.1:${port}/api/ping`);
    assert.deepEqual(await ping.json(), { ok: true });
    // Configured CLIENT_ORIGIN gets CORS headers; unlisted does not.
    const okRes = await fetch(`http://127.0.0.1:${port}/api/ping`, {
      headers: { Origin: 'https://main.d123abc.amplifyapp.com' },
    });
    assert.equal(okRes.headers.get('access-control-allow-origin'),
      'https://main.d123abc.amplifyapp.com');
    const badRes = await fetch(`http://127.0.0.1:${port}/api/ping`, {
      headers: { Origin: 'https://evilamplifyapp.com' },
    });
    assert.equal(badRes.headers.get('access-control-allow-origin'), null);
  } finally {
    child.kill('SIGTERM');
  }
});
