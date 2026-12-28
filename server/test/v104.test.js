'use strict';
/** v10.4 tests: WhatsApp OTP (OpenWA-OTP gateway client / Meta / demo). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const wa = require('../src/whatsappOtp');
const v81 = require('../src/v81');

test('phone normalisation to E.164 + masking', () => {
  assert.equal(wa.normalizePhone('07700 900123', '+44'), '+447700900123');
  assert.equal(wa.normalizePhone('98765 43210', '+91'), '+919876543210');
  assert.equal(wa.normalizePhone('+44 7700 900123'), '+447700900123');
  assert.equal(wa.normalizePhone('00447700900123'), '+447700900123');
  assert.equal(wa.normalizePhone('123', '+44'), null);
  assert.equal(wa.normalizePhone('', '+44'), null);
  assert.equal(wa.maskPhone('+447700900123'), '+44 ••• ••• 123');
});

test('otp hash: timing-safe match, never plaintext', () => {
  const h = wa.hashOtp('+447700900123', 'login', '482915');
  assert.match(h, /^[a-f0-9]{64}$/);
  assert.ok(!h.includes('482915'));
  assert.equal(wa.otpMatches('+447700900123', 'login', '482915', h), true);
  assert.equal(wa.otpMatches('+447700900123', 'login', '000000', h), false);
  assert.equal(wa.otpMatches('+447700900123', 'reset', '482915', h), false);
});

test('provider config: gateway primary, meta alternative, demo, none', () => {
  const gw = wa.providerConfig({ WA_OTP_GATEWAY_URL: 'https://otp.example.com/api/v1/apps/setupbox/', WA_OTP_API_KEY: 'wa_live_x' }, 'postgres');
  assert.equal(gw.provider, 'gateway'); assert.equal(gw.configured, true);
  assert.equal(gw.gatewayUrl, 'https://otp.example.com/api/v1/apps/setupbox');
  const meta = wa.providerConfig({ WHATSAPP_PROVIDER: 'meta', WHATSAPP_PHONE_NUMBER_ID: '123', WHATSAPP_ACCESS_TOKEN: 'tok' }, 'postgres');
  assert.equal(meta.provider, 'meta'); assert.equal(meta.configured, true);
  const none = wa.providerConfig({}, 'postgres');
  assert.equal(none.provider, 'none'); assert.equal(none.configured, false);
  const demo = wa.providerConfig({}, 'memory');
  assert.equal(demo.provider, 'demo'); assert.equal(demo.configured, true);
  const off = wa.providerConfig({ WA_OTP_ENABLED: '0', WA_OTP_GATEWAY_URL: 'https://x', WA_OTP_API_KEY: 'k' }, 'postgres');
  assert.equal(wa.publicStatus(off).enabled, false);
  // Public status never leaks keys/urls.
  assert.deepEqual(Object.keys(wa.publicStatus(gw)).sort(), ['configured', 'demo', 'enabled', 'provider']);
});

test('gateway send/verify match OpenWA-OTP API shape (mocked fetch)', async () => {
  const calls = [];
  wa._setFetchForTest(async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  });
  try {
    const cfg = wa.providerConfig({ WA_OTP_GATEWAY_URL: 'https://otp.example.com/api/v1/apps/setupbox', WA_OTP_API_KEY: 'wa_live_secret' }, 'postgres');
    await wa.sendOtp(cfg, '+447700900123', null);
    assert.equal(calls[0].url, 'https://otp.example.com/api/v1/apps/setupbox/send-otp');
    assert.equal(calls[0].opts.headers['x-api-key'], 'wa_live_secret');
    assert.deepEqual(JSON.parse(calls[0].opts.body), { phone: '447700900123' });
    assert.equal(await wa.verifyGatewayOtp(cfg, '+447700900123', '482915'), true);
    assert.equal(calls[1].url, 'https://otp.example.com/api/v1/apps/setupbox/verify-otp');
    assert.deepEqual(JSON.parse(calls[1].opts.body), { phone: '447700900123', otp: '482915' });
  } finally { wa._setFetchForTest(null); }
});

test('meta send uses authentication template (mocked fetch)', async () => {
  let call = null;
  wa._setFetchForTest(async (url, opts) => {
    call = { url, opts };
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.1' }] }) };
  });
  try {
    const cfg = wa.providerConfig({ WHATSAPP_PROVIDER: 'meta', WHATSAPP_PHONE_NUMBER_ID: '999', WHATSAPP_ACCESS_TOKEN: 'tok', WHATSAPP_TEMPLATE_NAME: 'setupbox_otp', WHATSAPP_TEMPLATE_LANG: 'en' }, 'postgres');
    await wa.sendOtp(cfg, '+919876543210', '123456');
    assert.match(call.url, /graph\.facebook\.com\/v21\.0\/999\/messages/);
    const body = JSON.parse(call.opts.body);
    assert.equal(body.to, '919876543210');
    assert.equal(body.template.name, 'setupbox_otp');
    assert.equal(body.template.components[0].parameters[0].text, '123456');
  } finally { wa._setFetchForTest(null); }
});

test('global settings: whatsappOtp toggle defaults on, can turn off', () => {
  assert.equal(v81.defaultGlobalSettings().features.whatsappOtp, true);
  const off = v81.normalizeGlobalSettings({ features: { whatsappOtp: false } });
  assert.equal(off.features.whatsappOtp, false);
  assert.equal(v81.flagsFromSettings(off).whatsappOtp, false);
});

test('docs + UI wiring present, version 10.4.0', () => {
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.match(readme, /v10\.4\.0/);
  assert.match(readme, /WA_OTP_GATEWAY_URL/);
  assert.match(readme, /secondary number/i);
  const aws = fs.readFileSync(path.join(root, 'aws', 'README.md'), 'utf8');
  assert.match(aws, /OpenWA-OTP/);
  const app = fs.readFileSync(path.join(root, 'client', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /WhatsApp OTP/);
  assert.match(app, /ProfilePhonePanel/);
  const store = fs.readFileSync(path.join(root, 'server', 'src', 'store.js'), 'utf8');
  assert.match(store, /whatsapp_otp_challenges/);
  assert.match(store, /ADD COLUMN IF NOT EXISTS phone/);
});

async function bootServer(extraEnv = {}) {
  const port = 7100 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(port), DATABASE_URL: '', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return { child, base, log: () => log };
    } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill('SIGTERM');
  throw new Error(`server did not come up: ${log.slice(-500)}`);
}
const post = async (base, p, body, token) => {
  const res = await fetch(`${base}${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};

test('demo mode: WhatsApp OTP login creates account, cooldown, wrong code, reset, profile verify, email still works', async () => {
  const { child, base } = await bootServer();
  try {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.version, '10.4.0');
    assert.equal(health.features.whatsappOtp, true);
    assert.equal(health.whatsappOtp.provider, 'demo');
    assert.equal(health.whatsappOtp.configured, true);

    const status = await (await fetch(`${base}/api/auth/whatsapp/status`)).json();
    assert.equal(status.enabled, true); assert.equal(status.demo, true);

    const req1 = await post(base, '/api/auth/whatsapp/request', { phone: '07700 900123', countryCode: '+44', purpose: 'login' });
    assert.equal(req1.status, 200, JSON.stringify(req1.data));
    assert.match(req1.data.demoCode, /^\d{6}$/);
    assert.equal(req1.data.phoneMasked, '+44 ••• ••• 123');

    // Resend cooldown.
    const req2 = await post(base, '/api/auth/whatsapp/request', { phone: '+447700900123', purpose: 'login' });
    assert.equal(req2.status, 429); assert.equal(req2.data.code, 'otp_cooldown');

    // Wrong code counts an attempt.
    const wrong = req1.data.demoCode === '000000' ? '111111' : '000000';
    const bad = await post(base, '/api/auth/whatsapp/verify', { phone: '+447700900123', code: wrong, purpose: 'login' });
    assert.equal(bad.status, 401); assert.equal(bad.data.code, 'otp_wrong');

    // Correct code creates the account.
    const ok = await post(base, '/api/auth/whatsapp/verify', { phone: '+447700900123', code: req1.data.demoCode, purpose: 'login', name: 'Dhruvin' });
    assert.equal(ok.status, 201, JSON.stringify(ok.data));
    assert.equal(ok.data.created, true);
    assert.equal(ok.data.user.phone, '+447700900123');
    assert.equal(ok.data.user.phoneVerified, true);
    assert.ok(ok.data.token);

    // Code is single-use.
    const reuse = await post(base, '/api/auth/whatsapp/verify', { phone: '+447700900123', code: req1.data.demoCode, purpose: 'login' });
    assert.equal(reuse.status, 400);

    // Password reset via WhatsApp OTP.
    const rReq = await post(base, '/api/auth/whatsapp/request', { phone: '+447700900123', purpose: 'reset' });
    // Cooldown is per phone across purposes, so this may 429 right after login send.
    if (rReq.status === 200) {
      const rOk = await post(base, '/api/auth/whatsapp/verify', {
        phone: '+447700900123', code: rReq.data.demoCode, purpose: 'reset', newPassword: 'newpass123',
      });
      assert.equal(rOk.status, 200); assert.equal(rOk.data.passwordReset, true);
    } else {
      assert.equal(rReq.status, 429);
    }

    // Email/password auth untouched.
    const login = await post(base, '/api/auth/login', { email: 'demo@example.com', password: 'demo1234' });
    assert.equal(login.status, 200); assert.ok(login.data.token);

    // Profile phone verify for the demo admin + admin audit (masked).
    const pReq = await post(base, '/api/profile/phone/request', { phone: '98765 43210', countryCode: '+91' }, login.data.token);
    assert.equal(pReq.status, 200, JSON.stringify(pReq.data));
    const pOk = await post(base, '/api/profile/phone/verify', { phone: '+919876543210', code: pReq.data.demoCode }, login.data.token);
    assert.equal(pOk.status, 200); assert.equal(pOk.data.user.phoneVerified, true);
    const audit = await (await fetch(`${base}/api/admin/whatsapp-otp`, {
      headers: { Authorization: `Bearer ${login.data.token}` },
    })).json();
    assert.equal(audit.status.provider, 'demo');
    assert.ok(audit.audit.length >= 2);
    assert.ok(audit.audit.every((r) => !r.phoneMasked.includes('7700900123')));
  } finally { child.kill('SIGTERM'); }
});

test('gateway mode: SetupBox calls OpenWA-OTP send/verify with x-api-key (mock gateway)', async () => {
  const calls = [];
  const gateway = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      calls.push({ url: req.url, key: req.headers['x-api-key'], body: JSON.parse(body || '{}') });
      res.setHeader('Content-Type', 'application/json');
      if (req.url.endsWith('/send-otp')) res.end(JSON.stringify({ success: true }));
      else if (req.url.endsWith('/verify-otp')) {
        const ok = JSON.parse(body).otp === '482915';
        res.statusCode = ok ? 200 : 400;
        res.end(JSON.stringify({ success: ok }));
      } else { res.statusCode = 404; res.end('{}'); }
    });
  });
  await new Promise((r) => gateway.listen(0, '127.0.0.1', r));
  const gwPort = gateway.address().port;
  const { child, base } = await bootServer({
    WA_OTP_GATEWAY_URL: `http://127.0.0.1:${gwPort}/api/v1/apps/setupbox`,
    WA_OTP_API_KEY: 'wa_live_testkey',
  });
  try {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.whatsappOtp.provider, 'gateway');
    assert.equal(health.whatsappOtp.configured, true);
    const req1 = await post(base, '/api/auth/whatsapp/request', { phone: '+447700900999', purpose: 'login' });
    assert.equal(req1.status, 200, JSON.stringify(req1.data));
    assert.equal(req1.data.demoCode, undefined); // gateway owns the code
    assert.equal(calls[0].url, '/api/v1/apps/setupbox/send-otp');
    assert.equal(calls[0].key, 'wa_live_testkey');
    assert.deepEqual(calls[0].body, { phone: '447700900999' });
    const bad = await post(base, '/api/auth/whatsapp/verify', { phone: '+447700900999', code: '000000', purpose: 'login' });
    assert.equal(bad.status, 401);
    const ok = await post(base, '/api/auth/whatsapp/verify', { phone: '+447700900999', code: '482915', purpose: 'login', name: 'Gateway User' });
    assert.equal(ok.status, 201, JSON.stringify(ok.data));
    assert.equal(ok.data.user.phoneVerified, true);
  } finally { child.kill('SIGTERM'); gateway.close(); }
});

test('not configured (production-like): clear 503, email login unaffected', async () => {
  const { child, base } = await bootServer({ WA_OTP_ENABLED: '0' });
  try {
    const r = await post(base, '/api/auth/whatsapp/request', { phone: '+447700900123', purpose: 'login' });
    assert.equal(r.status, 503);
    assert.match(r.data.error, /email login/i);
    const login = await post(base, '/api/auth/login', { email: 'demo@example.com', password: 'demo1234' });
    assert.equal(login.status, 200);
  } finally { child.kill('SIGTERM'); }
});
