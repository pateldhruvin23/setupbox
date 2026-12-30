/* Telnexa v11.4.1 — R2 images-only, security headers, API protection,
 * legal pages. Unit + real-server integration (demo/memory mode). */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const security = require('../src/security');
const mediaStorage = require('../src/mediaStorage');
const { migrateDbImagesToR2 } = require('../src/r2Migrate');
const { makeOriginChecker } = require('../src/cors');

const root = path.join(__dirname, '..', '..');
const read = (r) => fs.readFileSync(path.join(root, r), 'utf8');
const bigPng = `data:image/png;base64,${Buffer.alloc(4096, 7).toString('base64')}`;
const bigMp4 = `data:video/mp4;base64,${Buffer.alloc(4096, 7).toString('base64')}`;

function setR2Env() {
  process.env.MEDIA_S3_BUCKET = 'telnexa-images';
  process.env.MEDIA_S3_REGION = 'auto';
  process.env.MEDIA_S3_ACCESS_KEY_ID = 'test-access';
  process.env.MEDIA_S3_SECRET_ACCESS_KEY = 'test-secret';
  process.env.MEDIA_S3_ENDPOINT = 'https://acct123.r2.cloudflarestorage.com';
  process.env.MEDIA_S3_PUBLIC_BASE_URL = 'https://pub-test.r2.dev';
}
function clearR2Env() {
  for (const k of Object.keys(process.env)) if (k.startsWith('MEDIA_S3_')) delete process.env[k];
  mediaStorage._setFetchForTest(null);
}

test('version 11.4.1 + SW v30 + v114 css last', () => {
  for (const r of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(r)).version, '11.4.6', r);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v36/);
  assert.match(read('server/src/index.js'), /const VERSION = '11\.4\.6'/);
  const main = read('client/src/main.jsx');
  assert.ok(main.indexOf('v114.css') > main.indexOf('v1132.css'));
  assert.match(main, /stb_sw_reloaded'\) === '11\.4\.6'/);
});

test('CSP allows YouTube/fonts/socket/API, blocks framing/objects', () => {
  const csp = security.buildCsp();
  assert.match(csp, /frame-src https:\/\/www\.youtube\.com https:\/\/www\.youtube-nocookie\.com/);
  assert.match(csp, /img-src[^;]*https:/); // ytimg/yt3/R2/logos
  assert.match(csp, /style-src[^;]*fonts\.googleapis\.com/);
  assert.match(csp, /font-src[^;]*fonts\.gstatic\.com/);
  assert.match(csp, /connect-src 'self' https: wss:/); // API + socket.io
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'self'/);
  const vercel = JSON.parse(read('client/vercel.json'));
  const all = vercel.headers.find((h) => h.source === '/(.*)').headers;
  const get = (k) => all.find((h) => h.key === k)?.value;
  assert.equal(get('Content-Security-Policy'), csp);
  assert.match(get('Strict-Transport-Security'), /max-age=31536000/);
  assert.equal(get('X-Frame-Options'), 'DENY');
  assert.equal(get('X-Content-Type-Options'), 'nosniff');
  assert.match(get('Permissions-Policy'), /camera=\(self\)/);
  assert.match(get('Permissions-Policy'), /microphone=\(self\)/);
});

test('password policy: min 8 + letter/number + common blocked', () => {
  assert.ok(security.passwordProblem('short1'));
  assert.ok(security.passwordProblem('onlyletters'));
  assert.ok(security.passwordProblem('12345678'));
  assert.ok(security.passwordProblem('password123'));
  assert.ok(security.passwordProblem('Password123'));
  assert.ok(security.passwordProblem('qwerty123'));
  assert.equal(security.passwordProblem('demo1234'), null);
  assert.equal(security.passwordProblem('MyChannel99'), null);
});

test('SSRF guard: private/metadata/localhost blocked, public ok', async () => {
  for (const bad of [
    'http://169.254.169.254/latest/meta-data/', 'http://127.0.0.1:4000/api',
    'http://10.0.0.5/x', 'http://172.16.0.1/x', 'http://192.168.1.1/x',
    'http://[::1]/x', 'http://[::ffff:127.0.0.1]/x', 'http://[fe80::1]/x',
    'http://localhost/x', 'http://metadata.google.internal/x',
    'http://foo.local/x', 'file:///etc/passwd', 'gopher://x/',
    'https://user:pass@example.com/x',
  ]) {
    assert.ok(security.publicUrlProblem(bad), bad);
    await assert.rejects(() => security.assertPublicUrl(bad), /blocked|Only http|credentials/);
  }
  assert.equal(security.publicUrlProblem('https://i.ytimg.com/vi/x/hq.jpg'), null);
  // DNS name resolving to a private address is blocked.
  await assert.rejects(
    () => security.assertPublicUrl('https://sneaky.example/x', async () => [{ address: '10.1.2.3' }]),
    /private\/internal/,
  );
  const ok = await security.assertPublicUrl('https://example.com/x', async () => [{ address: '93.184.216.34' }]);
  assert.equal(ok.hostname, 'example.com');
  // Redirect to a private address is re-checked and blocked.
  await assert.rejects(
    () => security.safeFetch('https://example.com/x', {}, {
      lookup: async () => [{ address: '93.184.216.34' }],
      fetchImpl: async () => ({
        status: 302, headers: { get: () => 'http://169.254.169.254/' },
      }),
    }),
    /private\/internal/,
  );
});

test('rate limiter: 429 JSON + Retry-After after max', () => {
  const mw = security.createRateLimiter({
    name: 'test-limiter', windowMs: 60000, max: 3,
    accountKey: (req) => req.body?.email || null,
  });
  const run = () => {
    const out = { status: 200, body: null, headers: {} };
    const req = { method: 'POST', path: '/x', ip: '1.2.3.4', body: { email: 'a@example.com' }, headers: {} };
    const res = {
      set(k, v) { out.headers[k] = v; },
      status(c) { out.status = c; return this; },
      json(b) { out.body = b; return this; },
    };
    let nexted = false;
    mw(req, res, () => { nexted = true; });
    return { ...out, nexted };
  };
  assert.equal(run().nexted, true);
  assert.equal(run().nexted, true);
  assert.equal(run().nexted, true);
  const blocked = run();
  assert.equal(blocked.nexted, false);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.code, 'rate_limited');
  assert.ok(blocked.headers['Retry-After']);
});

test('PIN lockout tracker: 5 fails locks 15 min, success resets', () => {
  const uid = 'pin-test-user';
  security.pinSucceeded(uid);
  for (let i = 0; i < 4; i += 1) assert.equal(security.pinFailed(uid).lockedForSec, 0);
  assert.ok(security.pinFailed(uid).lockedForSec > 800);
  assert.ok(security.pinLockRemaining(uid) > 800);
  security.pinSucceeded(uid);
  assert.equal(security.pinLockRemaining(uid), 0);
});

test('R2 images only: video/doc never uploaded, image is', async () => {
  setR2Env();
  const calls = [];
  mediaStorage._setFetchForTest(async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, status: 200, text: async () => '' };
  });
  try {
    assert.equal(mediaStorage.status().provider, 'cloudflare-r2');
    assert.equal(mediaStorage.status().imagesOnly, true);
    assert.equal(mediaStorage.status().bucket, undefined, 'public status hides bucket');
    assert.equal(mediaStorage.adminStatus().bucket, 'telnexa-images');
    // Video passes through untouched — never PUT to R2.
    assert.equal(await mediaStorage.maybeStoreDataUrl(bigMp4, 'channels'), bigMp4);
    assert.equal(calls.length, 0);
    const out = await mediaStorage.offloadDeep(
      { logoUrl: bigPng, overlay: { mediaUrl: bigMp4 }, doc: 'data:application/pdf;base64,AAAA' },
      'channels',
    );
    assert.match(out.logoUrl, /^https:\/\/pub-test\.r2\.dev\/setupbox\/channels\/[a-f0-9]{24}\.png$/);
    assert.equal(out.overlay.mediaUrl, bigMp4);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].opts.headers['content-type'], 'image/png');
    // Strict upload rejects video with a clear code.
    await assert.rejects(
      () => mediaStorage.uploadImageDataUrl(bigMp4, 'x'),
      (e) => e.status === 400 && e.code === 'r2_images_only',
    );
  } finally { clearR2Env(); }
  // Unconfigured: DB fallback, strict upload explains setup.
  assert.equal(await mediaStorage.maybeStoreDataUrl(bigPng, 'x'), bigPng);
  await assert.rejects(
    () => mediaStorage.uploadImageDataUrl(bigPng, 'x'),
    (e) => e.status === 409 && e.code === 'r2_not_configured',
  );
});

test('migrate DB images to R2: idempotent, video skipped, counts', async () => {
  setR2Env();
  mediaStorage._setFetchForTest(async () => ({ ok: true, status: 200, text: async () => '' }));
  try {
    const channel = { id: 'c1', logoUrl: bigPng, logoOverlay: { mediaUrl: bigMp4 } };
    const user = { id: 'u1', avatarUrl: bigPng };
    const show = { id: 's1', posterUrl: bigPng, sourceUrl: bigMp4 };
    const store = {
      listAllUsers: async () => [user],
      listAllChannels: async () => [channel],
      listAllShows: async () => [show],
      v8List: async () => [],
      updateUser: async (id, patch) => Object.assign(user, patch),
      updateChannel: async (id, patch) => Object.assign(channel, patch),
      updateShow: async (id, patch) => Object.assign(show, patch),
      v8Update: async () => null,
    };
    const r1 = await migrateDbImagesToR2(store);
    assert.equal(r1.moved, 3);
    assert.equal(r1.recordsUpdated, 3);
    assert.ok(r1.skippedNonImage >= 1, 'overlay video skipped');
    assert.match(channel.logoUrl, /^https:\/\/pub-test\.r2\.dev\//);
    assert.equal(channel.logoOverlay.mediaUrl, bigMp4, 'video untouched');
    assert.equal(show.sourceUrl, bigMp4, 'source untouched');
    const r2 = await migrateDbImagesToR2(store);
    assert.equal(r2.moved, 0, 'idempotent re-run');
    assert.equal(r2.done, true);
  } finally { clearR2Env(); }
});

test('CORS: production no allow-all, amplify blanket removed, preview ok', () => {
  const prod = makeOriginChecker({ NODE_ENV: 'production' });
  assert.equal(prod('https://evil.example'), false);
  assert.equal(prod('https://setupbox-eight.vercel.app'), true);
  assert.equal(prod('https://setupbox-eight-abc123-team.vercel.app'), true);
  const check = makeOriginChecker({ CLIENT_ORIGIN: 'https://telnexa.example.com', NODE_ENV: 'production' });
  assert.equal(check('https://main.d123abc.amplifyapp.com'), false);
  assert.equal(check('https://www.telnexa.example.com'), true);
  const team = makeOriginChecker({ CLIENT_ORIGIN: 'https://x.example', VERCEL_TEAM_SLUG: 'myteam' });
  assert.equal(team('https://setupbox-eight-abc-otherteam.vercel.app'), false);
  assert.equal(team('https://setupbox-eight-abc-myteam.vercel.app'), true);
});

test('legal pages + footer + register checkbox wired', () => {
  const app = read('client/src/App.jsx');
  for (const r of ['/terms', '/privacy', '/cookies']) assert.ok(app.includes(`path="${r}"`), r);
  assert.match(app, /Terms &amp; Conditions/);
  assert.match(app, /agreeTerms/);
  const legal = read('client/src/Legal.jsx');
  for (const needle of ['YouTube', 'Premium', 'takedown', 'England and Wales',
    'Cloudflare R2', 'Last updated', 'CONTACT_EMAIL']) {
    assert.ok(legal.includes(needle), needle);
  }
  assert.ok(fs.existsSync(path.join(root, 'client/public/.well-known/security.txt')));
  assert.ok(fs.existsSync(path.join(root, 'R2-SETUP.md')));
  const guide = read('R2-SETUP.md');
  for (const needle of ['telnexa-images', 'Object Read & Write', 'MEDIA_S3_BUCKET',
    'MEDIA_S3_PUBLIC_BASE_URL', '10 GB', 'Lightsail', 'Move existing DB images']) {
    assert.ok(guide.includes(needle), needle);
  }
  const env = read('.env.example');
  assert.match(env, /CONTACT_EMAIL=/);
  assert.match(env, /MEDIA_IMAGE_MAX_KB=/);
});

/* ---- integration: real server, demo mode ---- */
test('server: headers, legal, auth policy, PIN lockout, logout-all, 429', async () => {
  const port = 7100 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: {
      ...process.env, PORT: String(port), DATABASE_URL: '', NODE_ENV: 'production',
      CLIENT_ORIGIN: 'https://setupbox-eight.vercel.app', ADMIN_EMAILS: 'boss@example.com',
      CONTACT_EMAIL: 'support@example.com',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const j = async (method, p, body, token, headers = {}) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, headers: res.headers, data: await res.json().catch(() => ({})) };
  };
  try {
    let health = null;
    for (let i = 0; i < 60 && !health; i += 1) {
      try {
        const res = await fetch(`${base}/api/health`, { headers: { 'X-Forwarded-Proto': 'https' } });
        if (res.ok) {
          health = await res.json();
          assert.match(res.headers.get('content-security-policy') || '', /youtube\.com/);
          assert.equal(res.headers.get('x-frame-options'), 'DENY');
          assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
          assert.match(res.headers.get('strict-transport-security') || '', /max-age=/);
          assert.equal(res.headers.get('x-powered-by'), null);
        }
      } catch { /* not up */ }
      if (!health) await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(health, `server did not come up: ${log.slice(-600)}`);
    assert.equal(health.version, '11.4.6');
    assert.equal(health.features.r2ImagesOnly, true);
    assert.equal(health.mediaStorage.bucket, undefined, 'health hides bucket');
    assert.ok(!JSON.stringify(health).includes('support@example.com'), 'health has no contact/secret leak');

    const legal = await j('GET', '/api/legal');
    assert.equal(legal.data.contactEmail, 'support@example.com');
    const secTxt = await (await fetch(`${base}/.well-known/security.txt`)).text();
    assert.match(secTxt, /Contact: mailto:support@example\.com/);

    // Register: terms + password policy enforced.
    let r = await j('POST', '/api/auth/register', { email: 'a1@example.com', password: 'channel99' });
    assert.equal(r.status, 400); assert.equal(r.data.code, 'terms_required');
    r = await j('POST', '/api/auth/register', { email: 'a2@example.com', password: 'password123', agreeTerms: true });
    assert.equal(r.status, 400); assert.equal(r.data.code, 'weak_password');
    r = await j('POST', '/api/auth/register', { email: 'boss@example.com', password: 'channel99', name: 'Boss', agreeTerms: true });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const token = r.data.token;
    assert.ok(token);

    // Sessions endpoint + admin security overview.
    r = await j('GET', '/api/profile/sessions', undefined, token);
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.data.sessions));
    r = await j('GET', '/api/admin/security/overview', undefined, token);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.r2.configured, false);
    assert.equal(r.data.headers.cspAllowsYoutube, true);
    // R2 test without config: friendly 409, admin-only.
    r = await j('POST', '/api/admin/media/r2-test', {}, token);
    assert.equal(r.status, 409); assert.equal(r.data.code, 'r2_not_configured');
    r = await j('POST', '/api/admin/media/migrate-images', {}, token);
    assert.equal(r.status, 409);

    // PIN lockout: 5 wrong = locked, correct PIN also refused.
    r = await j('POST', '/api/profile/pin', { password: 'channel99', pin: '1234' }, token);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    for (let i = 0; i < 4; i += 1) {
      r = await j('POST', '/api/profile/pin/verify', { pin: '9999' }, token);
      assert.equal(r.status, 401, `wrong pin ${i}`);
    }
    r = await j('POST', '/api/profile/pin/verify', { pin: '9999' }, token);
    assert.equal(r.status, 429); assert.equal(r.data.code, 'pin_locked');
    r = await j('POST', '/api/profile/pin/verify', { pin: '1234' }, token);
    assert.equal(r.status, 429, 'correct PIN refused while locked');

    // Logout-all revokes the token.
    r = await j('POST', '/api/profile/logout-all', {}, token);
    assert.equal(r.status, 200);
    r = await j('GET', '/api/auth/me', undefined, token);
    assert.equal(r.status, 401, 'old token revoked');

    // Auth rate limit: 10 wrong logins for one account, then 429 JSON.
    let last = null;
    for (let i = 0; i < 11; i += 1) {
      last = await j('POST', '/api/auth/login', { email: 'victim@example.com', password: 'wrongpass1' });
    }
    assert.equal(last.status, 429, JSON.stringify(last.data));
    assert.equal(last.data.code, 'rate_limited');
    assert.ok(last.headers.get('retry-after'));
  } finally {
    child.kill('SIGTERM');
  }
});
