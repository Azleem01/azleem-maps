// node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as E from '../web/js/engine.js';
import { Planner, FARE } from '../web/js/planner.js';

const read = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url)));
const net = E.decode(read('../web/data/network.json'));
const at = Date.parse('2027-01-14T18:30:00Z'); // an ordinary Thursday, 6:30pm
const PLACES = {
  brixton: [51.4626, -0.1145], bush: [51.5046, -0.2187], museums: [51.4966, -0.1764], hackney: [51.547, -0.0565], stratford: [51.5416, -0.0034],
  croydon: [51.3757, -0.0927], heathrow: [51.4713, -0.4524], enfield: [51.6523, -0.0807], wapping: [51.5043, -0.0559], rotherhithe: [51.5011, -0.0524],
};
const p = (k) => ({ lat: PLACES[k][0], lon: PLACES[k][1] });
const req = (a, b, more = {}) => ({ from: p(a), to: p(b), at, maxWalk: 1800, left: null, capped: false, layers: 1, ...more });

test('the network covers London', () => {
  assert.ok(net.lines.length > 600 && net.N > 17000);
  for (const l of ['53', '453', '148', 'n136', 'sl8']) assert.ok(net.byLine.has(l), l);
});

test('several buses are offered, not one', () => {
  const { plan } = new Planner(net, {}).first(req('hackney', 'brixton'));
  const lines = plan.groups[0].rows.map((r) => r.line);
  assert.ok(lines.length >= 3, lines.join());
});

test('one fare crosses London when it can', () => {
  for (const [a, b] of [['brixton', 'bush'], ['brixton', 'museums'], ['bush', 'brixton'], ['hackney', 'brixton'], ['brixton', 'croydon']]) {
    assert.equal(new Planner(net, {}).first(req(a, b)).plan.groups[0].rows[0].fare, FARE.single, `${a} to ${b}`);
  }
});

test('every pair of places has a plan, and its price is honest', () => {
  for (const a of Object.keys(PLACES)) for (const b of Object.keys(PLACES)) {
    if (a === b) continue;
    const found = new Planner(net, {}).first(req(a, b));
    assert.ok(found, `${a} to ${b}`);
    for (const g of found.plan.groups) for (const row of g.rows) {
      // Recount the fares from the times: a new one each time an hour runs out.
      let fares = 0, until = 0;
      for (const l of row.legs) if (l.kind === 'bus' && l.start > until) { fares++; until = l.start + E.HOUR * 1000; }
      assert.ok(fares * FARE.single <= row.fare, `${a} to ${b} on ${row.line}: said ${row.fare}, costs ${fares * FARE.single}`);
    }
  }
});

test('no single walk is longer than the limit', () => {
  for (const maxWalk of [600, 1800]) for (const [a, b] of [['brixton', 'bush'], ['enfield', 'croydon']]) {
    const found = new Planner(net, {}).first(req(a, b, { maxWalk }));
    for (const g of found?.plan.groups || []) for (const row of g.rows) {
      assert.ok(row.walk <= maxWalk);
      for (const l of row.legs) if (l.kind === 'walk') assert.ok((l.end - l.start) / 1000 <= maxWalk + 1);
    }
  }
});

test('walks never cross the Thames where there is no bridge', () => {
  const [a, b] = [PLACES.wapping, PLACES.rotherhithe];
  assert.ok(E.metres(...a, ...b) < 500);
  assert.ok(E.walkSecs(net, ...a, ...b) > 1200, 'Wapping to Rotherhithe goes round by a bridge');
});

test('a running hour is used before paying again', () => {
  const P = new Planner(net, {}), r = req('museums', 'brixton', { left: 40 * 60 });
  assert.equal(P.options(r)[0].fare, 0);
});

test('day buses do not run at 3am, night buses do', () => {
  const r = req('brixton', 'museums', { at: Date.parse('2027-01-14T03:00:00Z') });
  const { plan } = new Planner(net, {}).first(r);
  for (const g of plan.groups) for (const row of g.rows) for (const l of row.legs) if (l.kind === 'bus') {
    const pat = net.pats[net.ePat[l.e]];
    assert.ok(net.lines[l.line].night || (pat.h && pat.h[4].slice(0, 5).some((x) => x > 0)), net.lines[l.line].name);
  }
});

test('a bus turning short is not trusted past its last stop', () => {
  const P = new Planner(net, {});
  const s = net.index.get('490015048A'), e = P.position('453', 0, s), now = Date.now();
  // Predictions that stop after four calls, well inside the half hour TfL gives.
  P.runs.set('SHORT', { at: now, list: [1, 2, 3, 4].map((i) => ({ stop: net.ids[net.pStop[e + i]], due: now + i * 90_000, line: '453', dir: 0 })) });
  assert.equal(P.rideOf(e, now, 'SHORT').last, e + 4);
});

test('a closed stop is never used', () => {
  const P = new Planner(net, {}), r = req('brixton', 'bush');
  const used = (plan) => plan.groups.flatMap((g) => g.rows.flatMap((x) => x.legs.flatMap((l) => (l.kind === 'bus' ? [net.pStop[l.e], net.pStop[l.off]] : []))));
  const before = [...new Set(used(P.first(r).plan))].slice(0, 4);
  P.setClosures(before.map((s) => ({ stop: net.ids[s], from: 0, to: Infinity })));
  const { plan } = P.first(r);
  assert.equal(plan.fare, 185);
  for (const s of used(plan)) assert.ok(!before.includes(s), net.name(s));
});

test('the fare shown is never less than TfL would charge', () => {
  for (const at of ['2027-01-14T18:30:00Z', '2027-01-16T23:40:00Z', '2027-01-14T03:00:00Z']) for (const [a, b] of [['brixton', 'bush'], ['enfield', 'croydon'], ['hackney', 'enfield'], ['croydon', 'stratford']]) {
    const { plan } = new Planner(net, {}).first(req(a, b, { at: Date.parse(at) }));
    for (const r of plan.groups[0].rows) {
      let end = 0, paid = 0;
      for (const l of r.legs) if (l.kind === 'bus' && l.start >= end) { paid++; end = l.start + 3600_000; }
      assert.equal(r.sure, Math.min(555, paid * 185));
      assert.ok(r.sure <= r.fare, `${a} to ${b}: ${r.sure} against ${r.fare}`);
    }
  }
});

test('bank holidays keep Sunday times', () => {
  const days = { 2026: ['1-1', '4-3', '4-6', '5-4', '5-25', '8-31', '12-26', '12-28'], 2027: ['1-1', '3-26', '3-29', '5-3', '5-31', '8-30', '12-26', '12-27', '12-28'], 2028: ['1-1', '1-3', '4-14', '4-17', '5-1', '5-29', '8-28', '12-26'] };
  for (const [y, list] of Object.entries(days)) {
    const found = [];
    for (let t = Date.UTC(y, 0, 1); t < Date.UTC(+y + 1, 0, 1); t += 86_400_000) { const d = new Date(t); if (E.bankHoliday(+y, d.getUTCMonth() + 1, d.getUTCDate())) found.push(`${d.getUTCMonth() + 1}-${d.getUTCDate()}`); }
    assert.deepEqual(found, list, y);
  }
  assert.equal(E.londonClock(Date.parse('2026-12-28T10:00:00Z')).day, 0);
  assert.equal(E.londonClock(Date.parse('2027-07-01T10:30:00Z')).hour, 11.5);
});

test('nothing runs on Christmas Day', () => {
  const go = (at) => new Planner(net, {}).first(req('brixton', 'bush', { at: Date.parse(at) }));
  assert.equal(go('2026-12-24T23:50:00Z'), null);
  assert.equal(go('2026-12-25T12:00:00Z'), null);
  assert.ok(go('2026-12-24T17:00:00Z'));
  assert.ok(go('2026-12-26T12:00:00Z'));
});
