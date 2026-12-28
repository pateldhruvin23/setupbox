'use strict';
/** v10.6 UI polish + boot skeleton regression checks (static, no browser). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('instant boot skeleton is inline before the JS bundle', () => {
  const html = read('client/index.html');
  assert.match(html, /id="boot-skeleton"/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /boot-shimmer/);
  assert.match(html, /prefers-reduced-motion:reduce/);
  assert.match(html, /Still loading/);
  assert.ok(html.indexOf('boot-skeleton') < html.indexOf('/src/main.jsx'));
  assert.doesNotMatch(html, /setupbox-2xzt\.onrender\.com/);
});

test('skeletons, cards, search, studio tabs, accessibility wired', () => {
  const ui = read('client/src/UiV106.jsx');
  for (const name of ['PageSkeleton', 'ChannelCard106', 'HomeLiveRows', 'SearchPage',
    'StudioTabs', 'AccessibilityPanel', 'PullRefresh', 'EmptyState', 'SlowNotice']) {
    assert.match(ui, new RegExp(name), name);
  }
  const app = read('client/src/App.jsx');
  assert.match(app, /path="\/search"/);
  assert.match(app, /HomeLiveRows/);
  assert.match(app, /StudioTabs/);
  assert.match(app, /AccessibilityPanel/);
  assert.match(app, /authReady/);
  assert.match(app, /stb_cached_user/);
  assert.match(read('client/src/Guide.jsx'), /PageSkeleton variant="guide"/);
  assert.match(read('client/src/Premium.jsx'), /premium-benefits/);
  assert.match(read('client/src/main.jsx'), /ui-v106\.css/);
});

test('v10.6 CSS covers admin cards, focus, text size, reduced motion', () => {
  const css = read('client/src/ui-v106.css');
  assert.match(css, /data-text-size="xl"/);
  assert.match(css, /data-contrast="high"/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /\.adm-table thead\{display:none\}/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.match(css, /\.tv-osd-clock/);
  assert.match(css, /safe-area-inset-bottom/);
});

test('version + service worker bumped, WhatsApp OTP still removed', () => {
  for (const rel of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(rel)).version, '10.11.1', rel);
  }
  assert.match(read('server/src/index.js'), /VERSION = '10\.11\.1'/);
  assert.match(read('client/public/sw.js'), /telnexa-shell-v19/);
  assert.equal(fs.existsSync(path.join(root, 'client/src/WhatsAppOtp.jsx')), false);
  assert.doesNotMatch(read('client/src/UiV106.jsx'), /whatsapp/i);
});
