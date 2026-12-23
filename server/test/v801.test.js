'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { makeOriginChecker, normalizeOrigin } = require('../src/cors');

const env = { CLIENT_ORIGIN: 'https://setupbox-eight.vercel.app' };
const allowed = makeOriginChecker(env);

test('v8.0.1 CORS: production origin allowed', () => {
  assert.equal(allowed('https://setupbox-eight.vercel.app'), true);
});
test('v8.0.1 CORS: www twin allowed (was Failed to fetch)', () => {
  assert.equal(allowed('https://www.setupbox-eight.vercel.app'), true);
});
test('v8.0.1 CORS: Vercel preview deployment allowed', () => {
  assert.equal(allowed('https://setupbox-eight-git-main-pateldhruvin23.vercel.app'), true);
  assert.equal(allowed('https://setupbox-eight-abc123.vercel.app'), true);
});
test('v8.0.1 CORS: unrelated sites still rejected', () => {
  assert.equal(allowed('https://evil.example.com'), false);
  assert.equal(allowed('https://setupbox-eight.vercel.app.evil.com'), false);
  assert.equal(allowed('https://notsetupbox-eight.vercel.app'), false);
});
test('v8.0.1 CORS: localhost + no-origin allowed, trailing slash env ok', () => {
  assert.equal(allowed('http://localhost:5173'), true);
  assert.equal(allowed(undefined), true);
  const slash = makeOriginChecker({ CLIENT_ORIGIN: 'https://setupbox-eight.vercel.app/' });
  assert.equal(slash('https://setupbox-eight.vercel.app'), true);
  assert.equal(normalizeOrigin('https://SetupBox-Eight.vercel.app/'), 'https://setupbox-eight.vercel.app');
});

test('v8.0.1 api base normalisation', async () => {
  const { normalizeApiBase } = await import('../../client/src/apiBase.js');
  assert.equal(normalizeApiBase('https://setupbox-2xzt.onrender.com'), 'https://setupbox-2xzt.onrender.com');
  assert.equal(normalizeApiBase('https://setupbox-2xzt.onrender.com/'), 'https://setupbox-2xzt.onrender.com');
  assert.equal(normalizeApiBase('https://setupbox-2xzt.onrender.com/api'), 'https://setupbox-2xzt.onrender.com');
  assert.equal(normalizeApiBase('https://setupbox-2xzt.onrender.com/api/'), 'https://setupbox-2xzt.onrender.com');
  assert.equal(normalizeApiBase('setupbox-2xzt.onrender.com'), 'https://setupbox-2xzt.onrender.com');
  assert.equal(normalizeApiBase(''), '');
  assert.equal(normalizeApiBase(undefined), '');
});
