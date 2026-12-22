// Downloads every London bus route, its stops and its timetable from TfL.
//
//   node tools/fetch-network.mjs [folder]     about 45 minutes without a key
//   TFL_KEY=... node tools/fetch-network.mjs  about 5 minutes with one
//
// Progress is saved as it goes, so running it again picks up where it stopped.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { simplify } from './geo.mjs';

const out = process.argv[2] || 'raw';
const key = process.env.TFL_KEY || '';
const gap = key ? 140 : 1250; // stay inside 500 or 50 requests a minute
const FRESH = 5 * 86_400_000;

mkdirSync(out, { recursive: true });
const open = (f) => (existsSync(`${out}/${f}.json`) ? JSON.parse(readFileSync(`${out}/${f}.json`)) : {});
const seq = open('seq'), tt = open('tt'), when = open('when');
const store = () => { for (const [f, d] of [['seq', seq], ['tt', tt], ['when', when]]) writeFileSync(`${out}/${f}.json`, JSON.stringify(d)); };
const recent = (k) => when[k] && Date.now() - when[k] < FRESH;

let last = 0;
async function get(path) {
  for (let tries = 0; tries < 6; tries++) {
    const wait = last + gap - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    try {
      const url = `https://api.tfl.gov.uk/${path}${key ? `${path.includes('?') ? '&' : '?'}app_key=${key}` : ''}`;
      const r = await fetch(url, { signal: AbortSignal.timeout(40_000) });
      if (r.status === 429) { await new Promise((ok) => setTimeout(ok, 20_000)); continue; }
      if (r.status === 404 || r.status === 400) return null;
      if (!r.ok) throw new Error(`${r.status} ${path}`);
      return await r.json();
    } catch (err) {
      if (tries === 5) { console.warn('gave up on', path, err.message); return undefined; }
      await new Promise((ok) => setTimeout(ok, 3000 * (tries + 1)));
    }
  }
  return undefined;
}

const route = (d) => {
  const stops = {};
  for (const s of d.stopPointSequences || []) for (const p of s.stopPoint) stops[p.id] = [p.name, p.lat, p.lon, p.stopLetter || '', p.towards || ''];
  return {
    id: d.lineId, name: d.lineName, stops,
    sps: (d.stopPointSequences || []).map((s) => ({ dir: s.direction, b: s.branchId, ids: s.stopPoint.map((p) => p.id) })),
    olr: (d.orderedLineRoutes || []).map((o) => ({ n: o.name, ids: o.naptanIds })),
    ls: (d.lineStrings || []).map((x) => JSON.stringify(JSON.parse(x).map((l) => simplify(l.map(([lon, lat]) => [lat, lon]), 4).map(([lat, lon]) => [+lon.toFixed(5), +lat.toFixed(5)])))),
  };
};
const times = (d) => (!d?.timetable ? null : {
  from: d.timetable.departureStopId, dir: d.direction,
  routes: (d.timetable.routes || []).map((r) => ({
    iv: (r.stationIntervals || []).map((s) => ({ id: s.id, s: s.intervals.map((i) => i.stopId), t: s.intervals.map((i) => i.timeToArrival) })),
    sch: (r.schedules || []).map((s) => ({ n: s.name, kj: (s.knownJourneys || []).map((k) => [+k.hour, +k.minute, +k.intervalId]) })),
  })),
});

const lines = (await get('Line/Mode/bus'))?.map((l) => l.id);
if (!lines || lines.length < 500) throw new Error('TfL did not return the list of routes');
for (const id of Object.keys(seq)) if (!lines.includes(id)) { delete seq[id]; delete tt[`${id}|outbound`]; delete tt[`${id}|inbound`]; }

let n = 0;
for (const id of lines) {
  if (++n % 40 === 0) { store(); console.log(`${n}/${lines.length} routes`); }
  if (!recent(id) || !seq[id]) {
    const d = await get(`Line/${encodeURIComponent(id)}/Route/Sequence/all?excludeCrowding=true`);
    if (d) { seq[id] = route(d); when[id] = Date.now(); }
  }
  const L = seq[id];
  if (!L) continue;
  for (const dir of ['outbound', 'inbound']) {
    const k = `${id}|${dir}`;
    if (recent(k) && k in tt) continue;
    const here = new Set(L.sps.filter((s) => s.dir === dir).flatMap((s) => s.ids));
    if (!here.size) continue;
    const full = L.olr.map((o) => o.ids).filter((x) => here.has(x[0]) && here.has(x[1])).sort((a, b) => b.length - a.length)[0];
    const from = (full || L.sps.find((s) => s.dir === dir).ids)[0];
    const d = await get(`Line/${encodeURIComponent(id)}/Timetable/${from}?direction=${dir}`);
    if (d !== undefined) { tt[k] = times(d); when[k] = Date.now(); }
  }
}
store();
console.log(`${Object.keys(seq).length} routes and ${Object.values(tt).filter(Boolean).length} timetables saved to ${out}/`);
