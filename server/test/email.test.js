'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseSender, emailProvider, emailConfigured, sendLinkEmail, BREVO_ENDPOINT,
} = require('../src/email');

test('parseSender handles Name <email>, plain email, and invalid values', () => {
  assert.deepEqual(parseSender('Telnexa <You@Example.com>'), { name: 'Telnexa', email: 'you@example.com' });
  assert.deepEqual(parseSender('you@example.com'), { name: 'Telnexa', email: 'you@example.com' });
  assert.deepEqual(parseSender('<you@example.com>'), { name: 'Telnexa', email: 'you@example.com' });
  assert.equal(parseSender(''), null);
  assert.equal(parseSender('not-an-email'), null);
  assert.equal(parseSender('Telnexa <nope>'), null);
});

test('emailProvider prefers Brevo, falls back to SMTP, else none', () => {
  assert.equal(emailProvider({ BREVO_API_KEY: 'k', EMAIL_FROM: 'Telnexa <a@b.co>', SMTP_HOST: 'smtp.gmail.com', SMTP_FROM: 'a@b.co' }), 'brevo');
  assert.equal(emailProvider({ SMTP_HOST: 'smtp.gmail.com', SMTP_FROM: 'a@b.co' }), 'smtp');
  assert.equal(emailProvider({ BREVO_API_KEY: 'k' }), 'none'); // sender missing
  assert.equal(emailProvider({}), 'none');
  assert.equal(emailConfigured({ BREVO_API_KEY: 'k', EMAIL_FROM: 'a@b.co' }), true);
  assert.equal(emailConfigured({}), false);
});

test('sendLinkEmail posts the Brevo payload with api-key header', async () => {
  let seen;
  const fetchImpl = async (url, options) => {
    seen = { url, options, body: JSON.parse(options.body) };
    return { ok: true, status: 201, text: async () => '{"messageId":"x"}' };
  };
  const ok = await sendLinkEmail(
    { to: 'user@example.com', subject: 'Verify your Telnexa email', link: 'https://app.example/verify-email?token=abc', intro: 'Welcome' },
    { BREVO_API_KEY: 'test-key', EMAIL_FROM: 'Telnexa <sender@example.com>' },
    { fetchImpl },
  );
  assert.equal(ok, true);
  assert.equal(seen.url, BREVO_ENDPOINT);
  assert.equal(seen.options.method, 'POST');
  assert.equal(seen.options.headers['api-key'], 'test-key');
  assert.deepEqual(seen.body.sender, { name: 'Telnexa', email: 'sender@example.com' });
  assert.deepEqual(seen.body.to, [{ email: 'user@example.com' }]);
  assert.equal(seen.body.subject, 'Verify your Telnexa email');
  assert.match(seen.body.textContent, /verify-email\?token=abc/);
  assert.match(seen.body.htmlContent, /href="https:\/\/app\.example\/verify-email\?token=abc"/);
});

test('sendLinkEmail returns false on Brevo failure and never logs the key', async () => {
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    const ok = await sendLinkEmail(
      { to: 'user@example.com', subject: 'Reset', link: 'https://app.example/reset?token=abc', intro: 'Reset' },
      { BREVO_API_KEY: 'super-secret-key', EMAIL_FROM: 'sender@example.com' },
      { fetchImpl: async () => ({ ok: false, status: 401, statusText: 'Unauthorized', text: async () => '{"message":"Key not found super-secret-key"}' }) },
    );
    assert.equal(ok, false);
  } finally {
    console.error = originalError;
  }
  assert.match(errors.join('\n'), /brevo send failed/);
  assert.match(errors.join('\n'), /401/);
  assert.doesNotMatch(errors.join('\n'), /super-secret-key/);
});

test('sendLinkEmail times out instead of hanging', async () => {
  const fetchImpl = (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
    });
  });
  const ok = await sendLinkEmail(
    { to: 'user@example.com', subject: 'Verify', link: 'https://app.example/v', intro: 'Hi' },
    { BREVO_API_KEY: 'k', EMAIL_FROM: 'sender@example.com' },
    { fetchImpl, timeoutMs: 20 },
  );
  assert.equal(ok, false);
});
