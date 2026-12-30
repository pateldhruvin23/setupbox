'use strict';

/**
 * Transactional email for verification / password-reset links.
 *
 * Provider order:
 *   1. Brevo HTTPS API (BREVO_API_KEY + EMAIL_FROM) — works on Render's
 *      free tier, which blocks outbound SMTP ports 25/465/587.
 *   2. SMTP via nodemailer (SMTP_HOST + SMTP_FROM) — local / paid hosts.
 *   3. None — caller logs the link in demo mode only.
 *
 * Secrets are never logged. Failures log provider + status/error summary.
 */

const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Parse "Name <email@example.com>" or a plain address. Returns null if invalid. */
function parseSender(value, fallbackName = 'Telnexa') {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const angled = raw.match(/^(.*?)\s*<\s*([^<>\s]+)\s*>$/);
  if (angled) {
    const name = angled[1].trim().replace(/^["']|["']$/g, '') || fallbackName;
    const email = angled[2].trim().toLowerCase();
    return EMAIL_RE.test(email) ? { name, email } : null;
  }
  const email = raw.toLowerCase();
  return EMAIL_RE.test(email) ? { name: fallbackName, email } : null;
}

function emailProvider(env = process.env) {
  if (env.BREVO_API_KEY && parseSender(env.EMAIL_FROM || env.SMTP_FROM)) return 'brevo';
  if (env.SMTP_HOST && parseSender(env.SMTP_FROM || env.EMAIL_FROM)) return 'smtp';
  return 'none';
}

const emailConfigured = (env = process.env) => emailProvider(env) !== 'none';

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function linkEmailContent({ subject, link, intro }) {
  const text = `${intro}\n\n${link}\n\nIf you did not request this, you can ignore this email.`;
  const safeLink = escapeHtml(link);
  const html = [
    '<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#102a33">',
    '<h2 style="margin:0 0 12px">Telnexa</h2>',
    `<p style="line-height:1.5">${escapeHtml(intro)}</p>`,
    `<p style="margin:24px 0"><a href="${safeLink}" style="background:#0e7490;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:999px;display:inline-block;font-weight:bold">${escapeHtml(subject)}</a></p>`,
    `<p style="line-height:1.5;font-size:13px;color:#52666e">Or copy this link:<br><a href="${safeLink}">${safeLink}</a></p>`,
    '<p style="line-height:1.5;font-size:13px;color:#52666e">If you did not request this, you can ignore this email.</p>',
    '</div>',
  ].join('');
  return { text, html };
}

function summariseBody(body, secret) {
  let summary = String(body || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (secret) summary = summary.split(secret).join('[redacted]');
  return summary;
}

async function sendViaBrevo({ apiKey, from, to, subject, text, html, fetchImpl, timeoutMs = 10000 }) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw new Error('fetch is not available (Node 18+ required)');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await doFetch(BREVO_ENDPOINT, {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        sender: from,
        to: [{ email: to }],
        subject,
        textContent: text,
        htmlContent: html,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      let body = '';
      try { body = await response.text(); } catch { /* ignore */ }
      throw new Error(`Brevo HTTP ${response.status}: ${summariseBody(body, apiKey) || response.statusText || 'request failed'}`);
    }
    return true;
  } catch (error) {
    if (error && error.name === 'AbortError') {
      throw new Error(`Brevo request timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function sendViaSmtp({ env, from, to, subject, text, html }) {
  const nodemailer = require('nodemailer');
  const port = Number(env.SMTP_PORT) || 587;
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    secure: port === 465,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    ...(env.SMTP_USER
      ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASS || '' } }
      : {}),
  });
  await transport.sendMail({
    from: `${from.name} <${from.email}>`,
    to,
    subject,
    text,
    html,
  });
  return true;
}

/**
 * Send a verify/reset link email. Returns true only when a provider
 * accepted it. Never throws and never logs secrets or the link when a
 * provider is configured.
 */
async function sendLinkEmail({ to, subject, link, intro }, env = process.env, deps = {}) {
  const provider = emailProvider(env);
  const { text, html } = linkEmailContent({ subject, link, intro });

  if (provider === 'brevo') {
    try {
      await sendViaBrevo({
        apiKey: env.BREVO_API_KEY,
        from: parseSender(env.EMAIL_FROM || env.SMTP_FROM),
        to, subject, text, html,
        fetchImpl: deps.fetchImpl,
        timeoutMs: deps.timeoutMs,
      });
      console.log(`[email] sent via brevo: "${subject}" to ${to}`);
      return true;
    } catch (error) {
      console.error(`[email] brevo send failed for "${subject}" to ${to}: ${summariseBody(error.message, env.BREVO_API_KEY)}`);
      return false;
    }
  }

  if (provider === 'smtp') {
    try {
      await sendViaSmtp({
        env,
        from: parseSender(env.SMTP_FROM || env.EMAIL_FROM),
        to, subject, text, html,
      });
      console.log(`[email] sent via smtp: "${subject}" to ${to}`);
      return true;
    } catch (error) {
      console.error(`[email] smtp send failed for "${subject}" to ${to}: ${summariseBody(error.message, env.SMTP_PASS)}`);
      return false;
    }
  }

  if (env.BREVO_API_KEY && !parseSender(env.EMAIL_FROM || env.SMTP_FROM)) {
    console.error('[email] BREVO_API_KEY is set but EMAIL_FROM is missing/invalid — set EMAIL_FROM to a verified Brevo sender, e.g. Telnexa <you@example.com>');
  }
  return false;
}

/** Plain notification email (v11.4.1 R2 free-tier alerts) via the same
 * Brevo/SMTP providers. Returns true only when a provider accepted it;
 * never throws, never logs secrets. */
async function sendPlainEmail({ to, subject, text }, env = process.env, deps = {}) {
  const provider = emailProvider(env);
  const body = String(text || '');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#102a33">`
    + `<h2 style="margin:0 0 12px">Telnexa</h2><p style="line-height:1.5">${escapeHtml(body)}</p></div>`;
  try {
    if (provider === 'brevo') {
      await sendViaBrevo({ apiKey: env.BREVO_API_KEY,
        from: parseSender(env.EMAIL_FROM || env.SMTP_FROM),
        to, subject, text: body, html, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs });
      return true;
    }
    if (provider === 'smtp') {
      await sendViaSmtp({ env, from: parseSender(env.SMTP_FROM || env.EMAIL_FROM),
        to, subject, text: body, html });
      return true;
    }
  } catch (error) {
    console.error(`[email] ${provider} alert send failed for "${subject}" to ${to}: ${summariseBody(error.message, env.BREVO_API_KEY || env.SMTP_PASS)}`);
  }
  return false;
}

module.exports = {
  sendPlainEmail,
  BREVO_ENDPOINT,
  parseSender,
  emailProvider,
  emailConfigured,
  linkEmailContent,
  sendViaBrevo,
  sendLinkEmail,
};
