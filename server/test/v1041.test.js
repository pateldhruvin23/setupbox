'use strict';
/** v10.4.1 regression: WhatsApp OTP removed completely; email auth intact. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('whatsapp otp code, UI, toggle and env docs are gone', () => {
  assert.equal(fs.existsSync(path.join(root, 'client/src/WhatsAppOtp.jsx')), false);
  assert.equal(fs.existsSync(path.join(root, 'server/src/whatsappOtp.js')), false);
  const files = [
    'client/src/App.jsx', 'client/src/AdminV8.jsx', 'client/src/styles.css',
    'server/src/index.js', 'server/src/store.js', 'server/src/v8.js',
    'server/src/v81.js', '.env.example',
  ];
  for (const rel of files) {
    assert.doesNotMatch(read(rel), /whatsapp|wa_otp/i, `${rel} still references WhatsApp OTP`);
  }
  // Removal note stays in docs; gateway deploy instructions do not.
  assert.doesNotMatch(read('aws/README.md'), /WA_OTP_GATEWAY_URL=|deploy the OpenWA-OTP/);
  assert.doesNotMatch(read('README.md'), /WA_OTP_GATEWAY_URL=|Login page tabs/);
  const v81 = require('../src/v81');
  const settings = v81.normalizeGlobalSettings({});
  assert.equal('whatsappOtp' in settings.features, false);
  assert.equal('whatsappOtp' in v81.flagsFromSettings(settings), false);
  const v8 = require('../src/v8');
  assert.equal(v8.FEATURE_FLAGS.some((f) => f.key === 'whatsappOtp'), false);
});

test('server: OTP endpoints 404, health clean, email register/login/reset work', async () => {
  const port = 7300 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(port), DATABASE_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const post = (p, body, token) => fetch(base + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body || {}),
  });
  try {
    let health = null;
    for (let i = 0; i < 60 && !health; i += 1) {
      try {
        const res = await fetch(`${base}/api/health`);
        if (res.ok) health = await res.json();
      } catch { /* not up yet */ }
      if (!health) await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(health, `server did not come up: ${log.slice(-500)}`);
    assert.equal(health.version, '11.4.9');
    assert.equal('whatsappOtp' in health, false);
    assert.equal('whatsappOtp' in health.features, false);
    assert.equal('whatsappOtp' in health.flags, false);

    // Every WhatsApp OTP / phone-verify endpoint is gone.
    for (const [method, p] of [
      ['GET', '/api/auth/whatsapp/status'],
      ['POST', '/api/auth/whatsapp/request'],
      ['POST', '/api/auth/whatsapp/verify'],
      ['POST', '/api/profile/phone/request'],
      ['POST', '/api/profile/phone/verify'],
      ['GET', '/api/admin/whatsapp-otp'],
    ]) {
      const res = method === 'GET' ? await fetch(base + p) : await post(p, { phone: '+447700900123', code: '123456' });
      assert.equal(res.status, 404, `${method} ${p} should be 404, got ${res.status}`);
    }

    // Email register -> login -> forgot-password still work.
    const email = `v1041-${Date.now()}@example.com`;
    const reg = await post('/api/auth/register', { email, password: 'passw0rd1', agreeTerms: true, name: 'Test' });
    assert.equal(reg.status, 201, await reg.clone().text());
    const regBody = await reg.json();
    assert.ok(regBody.token);
    assert.equal('phone' in regBody.user, false);
    assert.equal('phoneVerified' in regBody.user, false);

    const login = await post('/api/auth/login', { email, password: 'passw0rd1' });
    assert.equal(login.status, 200, await login.clone().text());
    assert.ok((await login.json()).token);

    const forgot = await post('/api/auth/forgot-password', { email });
    assert.equal(forgot.status, 200, await forgot.clone().text());
  } finally {
    child.kill('SIGTERM');
  }
});
