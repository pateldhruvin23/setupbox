'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { flowForDay, groupSeries } = require('../src/seriesFlow');
const { guideProgrammes, scheduleSummary } = require('../src/guide');
const { normalizeProgramming } = require('../src/programming');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');
const channel = (settings = {}) => ({
  id: 'c1', name: 'Drama', category: 'Drama',
  createdAt: '2026-12-28T10:00:00Z',
  programmingSettings: { enabled: false, ...settings },
});
const ep = (n, extra = {}) => ({
  id: `e${n}`, title: `Wagle Ki Duniya Ep ${n}`, durationSec: 1800,
  sortOrder: n, createdAt: '2026-12-28T10:00:00Z', ...extra,
});
const filler = { id: 'news', title: 'Morning News', durationSec: 1800, sortOrder: 99, createdAt: '2026-12-28T10:00:00Z' };
const day = (d) => new Date(`${d}T12:00:00Z`);

test('version 11.3.2 + SW v29', () => {
  for (const r of ['package.json', 'client/package.json', 'server/package.json']) {
    assert.equal(JSON.parse(read(r)).version, '11.3.2', r);
  }
  assert.match(read('client/public/sw.js'), /telnexa-shell-v29/);
  assert.match(read('server/src/index.js'), /seriesDailyFlow: true/);
});

test('today Ep N, tomorrow Ep N+1 at same slot; rerun after finale', () => {
  const shows = [ep(1), ep(2), ep(3), filler];
  const d28 = flowForDay(channel(), shows, day('2026-12-28'), {})[0];
  assert.equal(d28.today.id, 'e1');
  assert.equal(d28.tomorrow.id, 'e2');
  assert.equal(d28.slotTime, '19:00');
  const d29 = flowForDay(channel(), shows, day('2026-12-29'), {})[0];
  assert.equal(d29.today.id, 'e2');
  assert.equal(d29.yesterday.id, 'e1'); // catch-up episode
  assert.equal(d29.tomorrowLabel, 'Ep 3');
  assert.equal(flowForDay(channel(), shows, day('2026-12-31'), {})[0].today.id, 'e1');
});

test('guide: only today episode airs, filler fills rest, gap-free', () => {
  const shows = [ep(1), ep(2), ep(3), filler];
  const ps = guideProgrammes(channel(), shows,
    new Date('2026-12-29T00:00:00Z'), new Date('2026-12-30T00:00:00Z'), day('2026-12-29'));
  const flow = ps.filter((p) => p.seriesFlow);
  assert.equal(flow.length, 1);
  assert.equal(flow[0].show.id, 'e2');
  assert.equal(flow[0].startsAt, '2026-12-29T19:00:00.000Z');
  assert.equal(flow[0].seriesFlow.tomorrowLabel, 'Ep 3');
  assert.ok(!ps.some((p) => p.show.id === 'e3'), 'tomorrow episode must not air early');
  assert.ok(ps.some((p) => p.show.id === 'news'));
  for (let i = 1; i < ps.length; i += 1) assert.equal(ps[i].startsAt, ps[i - 1].endsAt);
});

test('new episode joins queue: airs day after previous episode day', () => {
  // Ep1+Ep2 existed from anchor; Ep3 added on 29th (Ep2 day) -> airs 30th.
  const before = [ep(1), ep(2), filler];
  assert.equal(flowForDay(channel(), before, day('2026-12-29'), {})[0].today.id, 'e2');
  const after = [ep(1), ep(2), ep(3, { createdAt: '2026-12-29T09:00:00Z' }), filler];
  assert.equal(flowForDay(channel(), after, day('2026-12-29'), {})[0].today.id, 'e2');
  assert.equal(flowForDay(channel(), after, day('2026-12-30'), {})[0].today.id, 'e3');
});

test('missing episode number: next available airs next day, no blank', () => {
  const shows = [ep(1), ep(2), ep(4), filler];
  assert.equal(flowForDay(channel(), shows, day('2026-12-30'), {})[0].today.id, 'e4');
  assert.equal(flowForDay(channel(), shows, day('2026-12-30'), {})[0].todayLabel, 'Ep 4');
});

test('Part numbering and multiple series get distinct slots', () => {
  const shows = [
    { id: 'a1', title: 'Show A Part 1', durationSec: 1800, sortOrder: 1, createdAt: '2026-12-28T10:00:00Z' },
    { id: 'a2', title: 'Show A Part 2', durationSec: 1800, sortOrder: 2, createdAt: '2026-12-28T10:00:00Z' },
    ep(1), ep(2), filler,
  ];
  const flow = flowForDay(channel(), shows, day('2026-12-28'), {});
  assert.equal(flow.length, 2);
  assert.notEqual(flow[0].slotTime, flow[1].slotTime);
  assert.equal(flow[0].tomorrowLabel, 'Part 2');
});

test('London timezone: BST slot is 19:00 London = 18:00Z, date rolls at London midnight', () => {
  const ch = { ...channel(), createdAt: '2026-06-01T10:00:00Z' };
  const shows = [1, 2, 3].map((n) => ep(n, { createdAt: '2026-06-01T10:00:00Z' }));
  const ps = guideProgrammes(ch, shows,
    new Date('2026-06-01T23:00:00Z'), new Date('2026-06-02T23:00:00Z'), new Date('2026-06-02T12:00:00Z'));
  const flow = ps.filter((p) => p.seriesFlow);
  assert.equal(flow[0].show.id, 'e2'); // 2 June in London
  assert.equal(flow[0].startsAt, '2026-06-02T18:00:00.000Z');
});

test('non-series channel falls back to rotation; toggle off disables flow', () => {
  const plain = [filler, { ...filler, id: 'music', title: 'Music Hits', sortOrder: 100 }];
  assert.deepEqual(groupSeries(plain), []);
  const ps = guideProgrammes(channel(), plain,
    new Date('2026-12-29T00:00:00Z'), new Date('2026-12-30T00:00:00Z'), day('2026-12-29'));
  assert.ok(ps.length > 0 && !ps.some((p) => p.seriesFlow));
  const off = channel({ seriesDailyFlow: false });
  assert.deepEqual(flowForDay(off, [ep(1), ep(2)], day('2026-12-28'), off.programmingSettings), []);
  assert.equal(normalizeProgramming({}).seriesDailyFlow, true);
  assert.equal(normalizeProgramming({ seriesDailyFlow: false }).seriesDailyFlow, false);
});

test('auto 24/7 channel + scheduleSummary agree with guide at slot', () => {
  const ch = channel({ enabled: true, shuffle: true });
  const shows = [ep(1), ep(2), ep(3), filler];
  const at = new Date('2026-12-29T19:10:00Z');
  const summary = scheduleSummary(ch, shows, at);
  assert.equal(summary.now.show.id, 'e2');
  assert.equal(summary.now.seriesFlow.tomorrowLabel, 'Ep 3');
});

test('studio + guide UI wiring present', () => {
  assert.match(read('client/src/App.jsx'), /Series daily flow — next episode next day/);
  assert.match(read('client/src/App.jsx'), /series-flow-row/);
  assert.match(read('client/src/Guide.jsx'), /Tomorrow \{programme\.seriesFlow\.tomorrowLabel\}/);
});
