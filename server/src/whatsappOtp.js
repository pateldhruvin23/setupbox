'use strict';
/**
 * v10.4 WhatsApp OTP.
 *
 * Primary provider: a separately deployed OpenWA-OTP gateway
 * (https://github.com/UmangSattawan/OpenWA-OTP, MIT). The gateway
 * generates AND verifies the code itself:
 *   POST {WA_OTP_GATEWAY_URL}/send-otp    { phone: "447700900123" }
 *   POST {WA_OTP_GATEWAY_URL}/verify-otp  { phone, otp: "482915" }
 *   header: x-api-key: wa_live_...   (server-only, never sent to clients)
 * WA_OTP_GATEWAY_URL is the per-app endpoint, e.g.
 * https://otp.example.com/api/v1/apps/setupbox
 * SetupBox still tracks the challenge (cooldown/expiry/attempts/audit)
 * but never sees or stores the gateway's code.
 *
 * Alternative provider: official Meta WhatsApp Cloud API
 * (WHATSAPP_PROVIDER=meta). SetupBox generates the code, stores only a
 * SHA-256 hash, and sends it via an approved authentication template.
 *
 * Demo provider: in-memory/demo mode with no gateway configured —
 * SetupBox generates the code and returns it in the API response
 * clearly labelled demoCode so the flow can be tested end to end.
 * Never active when a real provider is configured or in production
 * Postgres mode without WA_OTP_DEMO=1.
 */
const crypto = require('crypto');

const OTP_TTL_MS = 5 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;
const MAX_SENDS_PER_HOUR = 5;

let fetchImpl = null;
const _setFetchForTest = (fn) => { fetchImpl = fn; };
const doFetch = (...args) => (fetchImpl || fetch)(...args);

/** Normalise to E.164 (+<digits>). Accepts countryCode like +44 / 44. */
function normalizePhone(input, countryCode) {
  let raw = String(input || '').trim().replace(/[\s\-().]/g, '');
  if (!raw) return null;
  if (raw.startsWith('00')) raw = `+${raw.slice(2)}`;
  if (!raw.startsWith('+')) {
    const cc = String(countryCode || '+44').replace(/[^\d]/g, '');
    if (!cc) return null;
    raw = `+${cc}${raw.replace(/^0+/, '')}`;
  }
  if (!/^\+[1-9]\d{7,14}$/.test(raw)) return null;
  return raw;
}
const phoneDigits = (e164) => String(e164 || '').replace(/[^\d]/g, '');
const maskPhone = (e164) => {
  const d = phoneDigits(e164);
  if (d.length < 6) return '•••';
  return `+${d.slice(0, 2)} ••• ••• ${d.slice(-3)}`;
};
const hashOtp = (phone, purpose, code) => crypto.createHash('sha256')
  .update(`setupbox-wa-otp:${phone}:${purpose}:${code}`).digest('hex');
function otpMatches(phone, purpose, code, expectedHash) {
  if (!expectedHash) return false;
  const a = Buffer.from(hashOtp(phone, purpose, code));
  const b = Buffer.from(String(expectedHash));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const generateCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

function providerConfig(env = process.env, storeMode = 'postgres') {
  const explicit = String(env.WHATSAPP_PROVIDER || '').trim().toLowerCase();
  const gatewayUrl = String(env.WA_OTP_GATEWAY_URL || '').trim().replace(/\/+$/, '');
  const gatewayKey = String(env.WA_OTP_API_KEY || '').trim();
  const metaId = String(env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const metaToken = String(env.WHATSAPP_ACCESS_TOKEN || '').trim();
  const envEnabled = !/^(0|false|off|no)$/i.test(String(env.WA_OTP_ENABLED ?? '1').trim());
  let provider = 'none';
  if (explicit === 'meta' || (!explicit && metaId && metaToken && !gatewayUrl)) provider = 'meta';
  else if (explicit === 'gateway' || gatewayUrl) provider = 'gateway';
  else if (explicit === 'demo' || env.WA_OTP_DEMO === '1' || storeMode === 'memory') provider = 'demo';
  const configured = provider === 'gateway' ? !!(gatewayUrl && gatewayKey)
    : provider === 'meta' ? !!(metaId && metaToken)
      : provider === 'demo';
  return {
    provider, configured, envEnabled,
    gatewayUrl, gatewayKey, metaId, metaToken,
    template: String(env.WHATSAPP_TEMPLATE_NAME || 'setupbox_otp').trim(),
    templateLang: String(env.WHATSAPP_TEMPLATE_LANG || 'en').trim(),
    templateButton: !/^(0|false|off|no)$/i.test(String(env.WHATSAPP_TEMPLATE_BUTTON ?? '1').trim()),
    graphVersion: String(env.WHATSAPP_GRAPH_VERSION || 'v21.0').trim(),
  };
}
/** Safe status for health/admin/UI — booleans + provider name only. */
const publicStatus = (cfg) => ({
  provider: cfg.provider, configured: cfg.configured,
  enabled: cfg.envEnabled && cfg.configured, demo: cfg.provider === 'demo',
});

async function gatewayCall(cfg, path, body) {
  let res;
  try {
    res = await doFetch(`${cfg.gatewayUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': cfg.gatewayKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
    });
  } catch (e) {
    throw Object.assign(new Error('WhatsApp OTP gateway is unreachable — please try email login, or retry in a moment'), { status: 502, code: 'wa_gateway_unreachable' });
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  return { ok: res.ok, status: res.status, data };
}

/**
 * Send an OTP. For gateway, code is null (gateway generates it).
 * For meta/demo, caller passes the generated code.
 */
async function sendOtp(cfg, phone, code) {
  if (cfg.provider === 'gateway') {
    const r = await gatewayCall(cfg, '/send-otp', { phone: phoneDigits(phone) });
    if (!r.ok || r.data?.success === false || r.data?.ok === false) {
      throw Object.assign(new Error(r.data?.error || r.data?.message || 'WhatsApp OTP could not be sent — check the number and try again'), { status: 502, code: 'wa_send_failed' });
    }
    return { provider: 'gateway' };
  }
  if (cfg.provider === 'meta') {
    const components = [{ type: 'body', parameters: [{ type: 'text', text: code }] }];
    if (cfg.templateButton) {
      components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] });
    }
    let res;
    try {
      res = await doFetch(`https://graph.facebook.com/${cfg.graphVersion}/${cfg.metaId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.metaToken}` },
        body: JSON.stringify({
          messaging_product: 'whatsapp', to: phoneDigits(phone), type: 'template',
          template: { name: cfg.template, language: { code: cfg.templateLang }, components },
        }),
        signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
      });
    } catch {
      throw Object.assign(new Error('WhatsApp (Meta) is unreachable — please try email login, or retry in a moment'), { status: 502, code: 'wa_meta_unreachable' });
    }
    let data = null;
    try { data = await res.json(); } catch { /* ignore */ }
    if (!res.ok) {
      console.error('[whatsapp-otp] meta send failed', res.status, data?.error?.message || '');
      throw Object.assign(new Error('WhatsApp OTP could not be sent — check the number and try again'), { status: 502, code: 'wa_send_failed' });
    }
    return { provider: 'meta' };
  }
  // demo
  console.log(`[whatsapp-otp] DEMO code for ${maskPhone(phone)}: ${code}`);
  return { provider: 'demo', demoCode: code };
}

/** Verify via gateway only; meta/demo verify locally against the hash. */
async function verifyGatewayOtp(cfg, phone, code) {
  const r = await gatewayCall(cfg, '/verify-otp', { phone: phoneDigits(phone), otp: String(code) });
  if (r.ok && (r.data?.success === true || r.data?.ok === true || r.data?.verified === true)) return true;
  if (r.status >= 500) {
    throw Object.assign(new Error('WhatsApp OTP gateway error — please retry in a moment'), { status: 502, code: 'wa_gateway_error' });
  }
  return false;
}

module.exports = {
  OTP_TTL_MS, RESEND_COOLDOWN_MS, MAX_ATTEMPTS, MAX_SENDS_PER_HOUR,
  normalizePhone, phoneDigits, maskPhone, hashOtp, otpMatches, generateCode,
  providerConfig, publicStatus, sendOtp, verifyGatewayOtp, _setFetchForTest,
};
