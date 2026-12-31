/* Telnexa v11.4.4 — SportScore free live scores (mock API, no network). */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const liveScore = require('../src/liveScore');
const v109 = require('../src/v109');
const root = path.join(__dirname, '..', '..');
const read = (r) => fs.readFileSync(path.join(root, r), 'utf8');

test('version 11.4.4 + SW v34 + v1144 css last + health feature', () => {
  for (const r of ['package.json', 'client/package.json', 'server/package.json'])
    assert.equal(JSON.parse(read(r)).version, '11.4.7', r);
  assert.match(read('client/public/sw.js'), /telnexa-shell-v39/);
  const main = read('client/src/main.jsx');
  assert.ok(main.indexOf('v1144.css') > main.indexOf('v1143.css'));
  assert.match(read('server/src/index.js'), /sportScoreFree: true/);
  assert.match(read('README.md'), /SportScore/);
  assert.match(read('.env.example'), /SPORTSCORE_API_KEY/);
});

test('sportscore url + settings sanitize', () => {
  assert.equal(liveScore.sportScoreUrl('football', 10),
    'https://sportscore.com/api/widget/matches/?sport=football&limit=10&src=telnexa');
  assert.match(liveScore.sportScoreUrl('nonsense', 999), /sport=football&limit=50/);
  assert.deepEqual(liveScore.sportScoreSettings({}),
    { enabled: true, sports: ['football', 'basketball', 'cricket', 'tennis'] });
  assert.deepEqual(liveScore.sportScoreSettings(
    { sportScoreEnabled: false, sportScoreSports: ['cricket', 'golf', 'cricket'] }),
    { enabled: false, sports: ['cricket'] });
  assert.deepEqual(liveScore.sportScoreSettings({ sportScoreSports: [] }).sports, []);
});

test('parse sportscore mock payload: live, upcoming null scores, finished', () => {
  const mock = { matches: [
    { home: 'Arsenal', away: 'Chelsea', home_score: '2', away_score: '1',
      status: 'Live', minute: 67, competition: 'Premier League',
      slug: 'arsenal-vs-chelsea' },
    { home: 'India', away: 'England', home_score: null, away_score: null,
      status: 'Not started', competition: 'T20 Series', slug: 'india-vs-england' },
    { home: 'Real Madrid', away: 'Barcelona', home_score: '3', away_score: '3',
      status: 'FT', competition: 'La Liga', slug: 'real-madrid-vs-barcelona' },
    { junk: true },
  ] };
  const a = liveScore.parseSportScore(mock, 'football');
  assert.equal(a.length, 3);
  assert.deepEqual([a[0].teamA, a[0].scoreA, a[0].clock, a[0].status, a[0].source],
    ['Arsenal', '2', "67'", 'live', 'sportscore']);
  assert.equal(a[0].externalId, 'sportscore:football:arsenal-vs-chelsea');
  assert.deepEqual([a[1].scoreA, a[1].status], ['', 'upcoming']);
  assert.equal(a[2].status, 'completed');
  const c = liveScore.parseSportScore({ matches: [
    { home: 'India', away: 'Australia', home_score: '186/5', away_score: '142/6',
      status: 'In Play', competition: 'ODI', slug: 'ind-vs-aus' }] }, 'cricket');
  assert.equal(c[0].sport, 'cricket');
  assert.equal(c[0].status, 'live');
  assert.deepEqual(liveScore.parseSportScore(null, 'tennis'), []);
  assert.deepEqual(liveScore.parseSportScore({ nope: 1 }, 'tennis'), []);
  // normalizeMatch keeps sportscore source
  assert.equal(v109.normalizeMatch(a[0]).source, 'sportscore');
});

test('manual scores win over sportscore; backoff quota-safe', () => {
  const existing = [
    { sport: 'football', teamA: 'Arsenal', teamB: 'Chelsea', source: 'manual', scoreA: '9' },
    { sport: 'cricket', teamA: 'India', teamB: 'England', source: 'sportscore' },
  ];
  const patches = liveScore.parseSportScore({ matches: [
    { home: 'Arsenal', away: 'Chelsea', home_score: '2', away_score: '1', status: 'Live', slug: 'a-c' },
    { home: 'Liverpool', away: 'Everton', home_score: '1', away_score: '0', status: 'Live', slug: 'l-e' },
  ] }, 'football');
  const { apply, skippedManual } = liveScore.mergeSportScore(existing, patches);
  assert.equal(skippedManual, 1);
  assert.equal(apply.length, 1);
  assert.equal(apply[0].teamA, 'Liverpool');
  assert.equal(liveScore.backoffMs(120000, 0), 120000);
  assert.equal(liveScore.backoffMs(120000, 1), 240000);
  assert.equal(liveScore.backoffMs(120000, 99), 1800000);
});

test('credit link + admin toggle present in client', () => {
  const v = read('client/src/V109.jsx');
  assert.match(v, /Powered by SportScore/);
  assert.match(v, /href="https:\/\/sportscore\.com\/"/);
  assert.ok(!/rel="[^"]*nofollow/.test(v), 'credit must be dofollow');
  assert.match(v, /SportScore free live scores/);
  assert.match(v, /Sync SportScore now/);
  assert.match(v, /manual scores always win/i);
  const adm = read('client/src/AdminV8.jsx');
  assert.match(adm, /sportScoreEnabled/);
  const routes = read('server/src/v109routes.js');
  assert.match(routes, /refreshSportScore/);
  assert.match(routes, /SPORTSCORE_API_KEY/);
  assert.match(routes, /sportScoreState/);
});
