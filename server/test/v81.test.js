'use strict';
/**
 * v8.1 — channel logo overlay (TV bug) + global user-side settings.
 * Pure logic + integration against the demo (in-memory) server:
 * overlay validation/permissions, settings CRUD + public subset,
 * enforcement (registrations off, limits, logo force-off, share off),
 * precedence (admin force > user pref > admin default).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const v81 = require('../src/v81');

const dataUrl = (mime, bytes) => `data:${mime};base64,${Buffer.alloc(bytes, 7).toString('base64')}`;

test('v8.1 overlay media validation: image/GIF/video, size, type', () => {
  assert.equal(v81.overlayMediaKind('https://x/logo.PNG?v=1'), 'image');
  assert.equal(v81.overlayMediaKind('https://x/logo.gif'), 'gif');
  assert.equal(v81.overlayMediaKind('https://x/logo.webm'), 'video');
  assert.equal(v81.overlayMediaKind(dataUrl('image/gif', 10)), 'gif');
  assert.equal(v81.validateOverlayMedia(dataUrl('image/png', 1000)).mediaType, 'image');
  assert.equal(v81.validateOverlayMedia(dataUrl('video/mp4', 1000)).mediaType, 'video');
  assert.throws(() => v81.validateOverlayMedia(dataUrl('image/png', 3 * 1024 * 1024)),
    /max 2MB/);
  assert.throws(() => v81.validateOverlayMedia(dataUrl('video/mp4', 6 * 1024 * 1024)),
    /max 5MB/);
  assert.throws(() => v81.validateOverlayMedia(dataUrl('application/pdf', 10)),
    /PNG, JPG, WebP, SVG or GIF/);
  assert.throws(() => v81.validateOverlayMedia('javascript:alert(1)'), /Logo overlay must be/);
});

test('v8.1 overlay normalize + resolve (fallback, force on/off)', () => {
  const o = v81.normalizeLogoOverlay({
    enabled: true, position: 'bottom-left', sizePct: 99, opacity: 5,
    marginPx: -3, animation: 'periodic', showSec: 8, intervalSec: 60, pill: true,
  });
  assert.equal(o.sizePct, 40); assert.equal(o.opacity, 1); assert.equal(o.marginPx, 0);
  assert.throws(() => v81.normalizeLogoOverlay({
    mediaUrl: 'https://x/v.mp4', mediaType: 'video', durationSec: 30,
  }), /5–10 seconds/);
  const chan = { logoUrl: 'https://x/chan.png', logoOverlay: { enabled: false } };
  assert.equal(v81.resolveLogoOverlay(chan, 'on').visible, false);
  assert.equal(v81.resolveLogoOverlay(chan, 'force-on').visible, true);
  assert.equal(v81.resolveLogoOverlay(chan, 'force-on').mediaUrl, 'https://x/chan.png');
  const on = { logoUrl: '', logoOverlay: { enabled: true, mediaUrl: 'https://x/a.gif' } };
  assert.equal(v81.resolveLogoOverlay(on, 'on').mediaType, 'gif');
  assert.equal(v81.resolveLogoOverlay(on, 'force-off').visible, false);
  assert.equal(v81.resolveLogoOverlay({ logoUrl: '', logoOverlay: { enabled: true } }, 'on').visible,
    false, 'no media anywhere = hidden');
});

test('v8.1 global settings normalize, flags sync, precedence, limits', () => {
  const s = v81.normalizeGlobalSettings({
    site: { name: '  MyTV  ', supportEmail: 'a@b.co' },
    features: { store: false, logoOverlay: 'force-off', bogus: true },
    defaults: { accent: 'nope', quality: '720', guideDensity: 'compact' },
    limits: { maxChannelsPerUser: 3, uploadSizeKb: 99999 },
  });
  assert.equal(s.site.name, 'MyTV');
  assert.equal(s.features.store, false);
  assert.equal(s.features.logoOverlay, 'force-off');
  assert.equal(s.defaults.accent, 'violet');
  assert.equal(s.defaults.quality, '720');
  assert.equal(s.limits.uploadSizeKb, 5120);
  const flags = v81.flagsFromSettings(s);
  assert.equal(flags.store, false); assert.equal(flags.share, true);
  assert.equal(v81.resolvePreference({ forced: false, userValue: true, adminDefault: true }), false);
  assert.equal(v81.resolvePreference({ userValue: 'mine', adminDefault: 'theirs' }), 'mine');
  assert.equal(v81.resolvePreference({ adminDefault: 'theirs' }), 'theirs');
  assert.match(v81.limitError('channels', 3, 3), /channel limit reached/);
  assert.equal(v81.limitError('channels', 2, 3), null);
  assert.equal(v81.limitError('shows', 999, 0), null, '0 = unlimited');
});

async function waitForHealth(base, child) {
  for (let i = 0; i < 80; i += 1) {
    if (child.exitCode !== null) throw new Error('server exited early');
    try { const r = await fetch(`${base}/api/health`); if (r.ok) return r.json(); } catch { /* up soon */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('server did not start');
}

test('v8.1 integration: overlay + global settings enforcement', async (t) => {
  const port = 5600 + Math.floor(Math.random() * 300);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(port), DATABASE_URL: '', ADMIN_EMAILS: 'boss@example.com' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill('SIGKILL'); });
  const health = await waitForHealth(base, child);
  assert.equal(health.version, '11.4.4');
  assert.equal(health.features.logoOverlay, true);
  assert.equal(health.features.globalSettings, true);
  const call = async (method, url, { token, body } = {}) => {
    const r = await fetch(`${base}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };

  const demo = await call('POST', '/api/auth/login',
    { body: { email: 'demo@example.com', password: 'demo1234' } });
  const admin = demo.data.token;
  assert.ok(admin, 'demo super admin login');
  // v9: employees must clock in (face) before admin access by
  // default; this suite tests v8.1 settings, so turn the gate off.
  await call('PATCH', '/api/admin/settings', {
    token: admin,
    body: { settings: { staff: { clockInRequired: false, faceClockRequired: false } } },
  });
  const reg = await call('POST', '/api/auth/register',
    { body: { email: 'viewer81@example.com', password: 'viewer1234', agreeTerms: true, name: 'Viewer' } });
  const viewer = reg.data.token;
  assert.ok(viewer);

  // Public subset: settings present, no admin-only fields.
  const pub = await call('GET', '/api/public/config');
  assert.equal(pub.data.settings.site.name, 'Telnexa');
  assert.equal(pub.data.settings.features.logoOverlay, 'on');
  assert.equal(pub.data.flags.share, true);

  // Normal user cannot read/write admin settings.
  assert.equal((await call('GET', '/api/admin/settings', { token: viewer })).status, 403);
  assert.equal((await call('PATCH', '/api/admin/settings',
    { token: viewer, body: { settings: { site: { name: 'Hax' } } } })).status, 403);

  // Channel + overlay by owner; GIF accepted, oversize/bad type rejected.
  await call('POST', '/api/uploader/become', { token: viewer, body: {} });
  const created = await call('POST', '/api/channels', {
    token: viewer, body: { name: 'Overlay TV', logoOverlay: { enabled: true } },
  });
  assert.equal(created.status, 201);
  const chanId = created.data.channel.id;
  assert.equal(created.data.channel.logoOverlay.enabled, true);
  const patched = await call('PATCH', `/api/channels/${chanId}`, {
    token: viewer,
    body: {
      logoOverlay: {
        enabled: true, mediaUrl: dataUrl('image/gif', 2000),
        position: 'bottom-right', sizePct: 15, opacity: 0.8,
        animation: 'periodic', showSec: 8, intervalSec: 60, pill: true,
      },
    },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.channel.logoOverlay.mediaType, 'gif');
  assert.equal(patched.data.channel.logoOverlayResolved.visible, true);
  const bad = await call('PATCH', `/api/channels/${chanId}`, {
    token: viewer, body: { logoOverlay: { mediaUrl: dataUrl('application/pdf', 10) } },
  });
  assert.equal(bad.status, 400);

  // Another user (not owner/editor) cannot change the overlay.
  const reg2 = await call('POST', '/api/auth/register',
    { body: { email: 'other@example.com', password: 'other1234', agreeTerms: true, name: 'Other' } });
  const denied = await call('PATCH', `/api/channels/${chanId}`, {
    token: reg2.data.token, body: { logoOverlay: { enabled: false } },
  });
  assert.ok([403, 404].includes(denied.status));

  // Admin: force logo overlay off -> resolved hidden + enabling rejected.
  let r = await call('PATCH', '/api/admin/settings', {
    token: admin,
    body: { settings: { features: { logoOverlay: 'force-off' } } },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.features.logoOverlay, 'force-off');
  const detail = await call('GET', `/api/channels/${chanId}`, { token: viewer });
  assert.equal(detail.data.channel.logoOverlayResolved.visible, false);
  const enable = await call('PATCH', `/api/channels/${chanId}`, {
    token: viewer, body: { logoOverlay: { enabled: true } },
  });
  assert.equal(enable.status, 403);
  assert.equal(enable.data.code, 'feature_disabled');

  // Limits: max 1 channel for viewer (already has 1) -> next rejected.
  r = await call('PATCH', '/api/admin/settings', {
    token: admin,
    body: {
      settings: {
        features: { logoOverlay: 'on' },
        limits: { maxChannelsPerUser: 1, maxShowsPerChannel: 1 },
        site: { name: 'My Telnexa', footerText: 'Enjoy' },
      },
    },
  });
  assert.equal(r.status, 200);
  const over = await call('POST', '/api/channels',
    { token: viewer, body: { name: 'One too many' } });
  assert.equal(over.status, 403);
  assert.equal(over.data.code, 'limit_reached');
  const show1 = await call('POST', `/api/channels/${chanId}/shows`, {
    token: viewer, body: { title: 'S1', youtubeUrl: 'https://youtu.be/aqz-KE-bpKQ' },
  });
  assert.ok([200, 201].includes(show1.status));
  const show2 = await call('POST', `/api/channels/${chanId}/shows`, {
    token: viewer, body: { title: 'S2', youtubeUrl: 'https://youtu.be/M7lc1UVf-VE' },
  });
  assert.equal(show2.status, 403);
  assert.equal(show2.data.code, 'limit_reached');

  // Registrations off + share off enforced server-side.
  r = await call('PATCH', '/api/admin/settings', {
    token: admin,
    body: { settings: { features: { registrations: false, share: false } } },
  });
  assert.equal(r.status, 200);
  const regOff = await call('POST', '/api/auth/register',
    { body: { email: 'late@example.com', password: 'late12345', agreeTerms: true, name: 'Late' } });
  assert.equal(regOff.status, 503);
  assert.equal(regOff.data.code, 'feature_disabled');
  const shareOff = await call('POST', `/api/channels/${chanId}/share`,
    { token: viewer, body: {} });
  assert.equal(shareOff.status, 503);
  const pub2 = await call('GET', '/api/public/config');
  assert.equal(pub2.data.settings.site.name, 'My Telnexa');
  assert.equal(pub2.data.flags.registrations, false);

  // Employee with settings.manage needs approval (settings.change).
  const emp = await call('POST', '/api/admin/employees', {
    token: admin,
    body: { email: 'other@example.com', permissions: ['settings.manage'] },
  });
  assert.ok([200, 201].includes(emp.status), JSON.stringify(emp.data));
  const empTry = await call('PATCH', '/api/admin/settings', {
    token: reg2.data.token,
    body: { settings: { site: { name: 'Employee rename' } } },
  });
  assert.equal(empTry.status, 202);
  assert.equal(empTry.data.approvalRequired, true);
  const pub3 = await call('GET', '/api/public/config');
  assert.equal(pub3.data.settings.site.name, 'My Telnexa', 'not applied before approval');
});
