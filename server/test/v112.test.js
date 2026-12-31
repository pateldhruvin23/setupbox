/* Telnexa v11.3.0 — AI report safety, manager, dedupe, collage,
   announcement audience, small logo, Education category. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const v112 = require('../src/v112');
const perms = require('../src/permissions');
const v81 = require('../src/v81');
const root = path.join(__dirname, '..', '..');
const read = (r) => fs.readFileSync(path.join(root, r), 'utf8');

test('version 11.3.0 + SW v26 + v112 css last', () => {
  for (const r of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(r)).version, '11.4.8', r);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v40/);
  assert.match(read('server/src/index.js'), /const VERSION = '11\.4\.8'/);
  const main = read('client/src/main.jsx');
  assert.ok(main.indexOf('v112.css') > main.indexOf('v111.css'));
});

test('AI report/draft approval never publishes homepage offer', () => {
  assert.equal(v112.explicitPublishIntent('channel health report publish karo'), false);
  assert.equal(v112.explicitPublishIntent('publish homepage offer WEL2027'), true);
  assert.equal(v112.approvalPublishes({ payload: { kind: 'publish_offer' } }), false);
  assert.equal(v112.approvalPublishes({ payload: { kind: 'publish_offer', explicitPublish: true } }), true);
  assert.equal(v112.isLegacyAiOffer({ source: 'ai-team', enabled: true }), true);
  assert.equal(v112.isLegacyAiOffer({ source: 'ai-team', enabled: true, explicitPublish: true }), false);
  const routes = read('server/src/aiTeamRoutes.js');
  assert.match(routes, /ai_reports/);
  assert.match(routes, /cleanup-offers/);
  assert.doesNotMatch(read('server/src/aiTeam.js'), /kind: 'publish_offer'/);
});

test('announcement all = every non-banned user with breakdown', () => {
  const users = Array.from({ length: 10 }, (_, i) => ({
    id: i, banned: i === 9, emailVerified: i < 5, createdAt: new Date().toISOString(),
  }));
  const { targets, breakdown } = v112.announcementAudience(users, 'all');
  assert.equal(targets.length, 9);
  assert.equal(breakdown.totalUsers, 10);
  assert.equal(breakdown.excludedBanned, 1);
  assert.match(breakdown.note, /9 of 10/);
});

test('manager preset: edit all + settings, super-only excluded', () => {
  const mgr = { role: 'employee', staffPreset: 'manager', staffPermissions: [] };
  assert.equal(perms.isManager(mgr), true);
  assert.equal(perms.staffRoleLabel(mgr), 'Manager');
  const eff = perms.effectivePermissions(mgr);
  for (const k of ['channels.editAll', 'settings.manage', 'ai_team.approve', 'announcements.send']) {
    assert.ok(eff.includes(k), k);
  }
  for (const k of ['roles.manage', 'security.manage', 'flags.manage']) {
    assert.ok(!eff.includes(k), k);
  }
  assert.equal(perms.staffRoleLabel({ role: 'employee', staffPermissions: [] }), 'Employee');
  assert.match(read('server/src/index.js'), /source: 'manager'/);
});

test('dedupe preview keeps first, lists extras, no auto-delete', () => {
  const plan = v112.dedupePlan([
    { id: 1, title: 'A', youtubeVideoId: 'x' },
    { id: 2, title: 'A copy', youtubeVideoId: 'x' },
    { id: 3, title: 'B', youtubeVideoId: 'y' },
    { id: 4, title: 'b', youtubeVideoId: '' },
    { id: 5, title: 'B', youtubeVideoId: '' },
  ]);
  assert.equal(plan.duplicateCount, 2);
  assert.deepEqual(plan.removeIds.sort(), [2, 5]);
  assert.match(read('server/src/index.js'), /duplicates are never auto-deleted/);
});

test('collage svg + small top-right logo default 6%', () => {
  const url = v112.collageSvg(['https://yt3.ggpht.com/a', 'https://yt3.ggpht.com/b'], 'Podcast');
  assert.match(url, /^data:image\/svg\+xml;base64,/);
  const d = v81.defaultLogoOverlay();
  assert.equal(d.position, 'top-right');
  assert.equal(d.sizePct, 6);
  assert.match(read('client/src/V112.jsx'), /Make collage from sync sources/);
});

test('Education category selectable + multi-source sync defaults', () => {
  assert.match(read('client/src/App.jsx'), /'Education'/);
  assert.match(read('server/src/programming.js'), /'Education'/);
  const app = read('client/src/App.jsx');
  assert.match(app, /Multiple sources supported/);
  assert.match(app, /latest first/);
  assert.match(app, /skipPremieres: true/);
});
