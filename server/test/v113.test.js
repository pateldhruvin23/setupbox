/* Telnexa v11.3.0 — organised UI, PIN gate, inbox, episode sort. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ep = require('../src/episodeSort');
const root = path.join(__dirname, '..', '..');
const read = (r) => fs.readFileSync(path.join(root, r), 'utf8');

test('version 11.3.0 + SW v27 + v113 css last', () => {
  for (const r of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(r)).version, '11.4.3', r);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v33/);
  assert.match(read('server/src/index.js'), /const VERSION = '11\.4\.3'/);
  const main = read('client/src/main.jsx');
  assert.ok(main.indexOf('v113.css') > main.indexOf('v1121.css'));
});

test('checkbox + theme dot root-cause fixes in v113.css', () => {
  const css = read('client/src/v113.css');
  assert.match(css, /input\[type="checkbox"\][^{]*\{[^}]*width:20px!important;height:20px!important/);
  assert.match(css, /aspect-ratio:1\/1/);
  assert.match(css, /\.store-card--compact/);
  assert.match(css, /\.offers-scroll/);
});

test('jump back in removed, store compact, pin gate + reminders wired', () => {
  assert.doesNotMatch(read('client/src/V111.jsx'), /<JumpBackIn/);
  const app = read('client/src/App.jsx');
  assert.match(app, /PinGate user=\{user\} label="Studio"/);
  assert.match(app, /PinGate user=\{user\} label="Advertise"/);
  assert.match(app, /path="\/reminders"/);
  assert.match(app, /store-card--compact/);
  assert.match(app, /Auto-organise by episode/);
  const srv = read('server/src/index.js');
  assert.match(srv, /\/api\/profile\/pin\/verify/);
  assert.match(srv, /\/api\/inbox/);
  assert.match(srv, /hasAccessPin/);
  assert.doesNotMatch(srv, /accessPinHash: u\./);
  assert.match(read('server/src/store.js'), /access_pin_hash/);
});

test('episode parser: Ep/Episode/E01/S01E05/Part', () => {
  assert.equal(ep.parseEpisode('Taarak Ep 12').episode, 12);
  assert.equal(ep.parseEpisode('Show Episode 3 - funny').episode, 3);
  assert.equal(ep.parseEpisode('Serial E07').episode, 7);
  const se = ep.parseEpisode('Drama S02E05');
  assert.equal(se.season, 2); assert.equal(se.episode, 5);
  assert.equal(ep.parseEpisode('Movie Part 2').part, 2);
  assert.equal(ep.parseEpisode('News Live').numbered, false);
});

test('episode sort: natural order within series, stable groups', () => {
  const shows = [
    { id: 1, title: 'Taarak Ep 10' }, { id: 2, title: 'Taarak Ep 2' },
    { id: 3, title: 'Taarak Ep 1' }, { id: 4, title: 'Movie Part 2' },
    { id: 5, title: 'Movie Part 1' }, { id: 6, title: 'News Live' },
  ];
  assert.deepEqual(ep.sortShowsByEpisode(shows).map((s) => s.id), [3, 2, 1, 5, 4, 6]);
  assert.equal(ep.hasEpisodeNumbers(shows), true);
  assert.equal(ep.hasEpisodeNumbers([{ title: 'News' }]), false);
});
