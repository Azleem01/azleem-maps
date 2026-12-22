// Turns raw TfL API responses (saved by fetch-network.mjs) into the two files
// the app ships with: network.json (stops, routes, run times, frequencies)
// and shapes.json (the road each route follows).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { metres, encodeLine, simplify } from './geo.mjs';

const SKIP = new Set(['scs']); // the Silvertown shuttle only carries people with bikes

const clean = (s) =>
  s.replace(/&amp;/g, '&').replace(/<>|>T<|#|\[DLR\]|\(DLR\)/g, ' ').replace(/\s+/g, ' ')
    .replace(/\s*\/\s*/g, ' / ').replace(/ \/ $/, '').replace(/'/g, '’').trim();

// ---- timetables ------------------------------------------------------------

// Which calendar days (0 = Sunday) a TfL schedule name covers.
function daysFor(name) {
  const n = name.toLowerCase();
  if (n.startsWith('mo-th night')) return [1, 2, 3, 4];
  if (n.startsWith('mo-fr night')) return [1, 2, 3, 4, 5];
  if (n.startsWith('friday night')) return [5];
  if (n.startsWith('saturday night')) return [6];
  if (n.startsWith('sunday night')) return [0];
  if (/mon(day)? to thu/.test(n) || /^mon-th/.test(n)) return [1, 2, 3, 4];
  if (/mon(day)? to fri/.test(n) || /^mon-fri/.test(n)) return [1, 2, 3, 4, 5];
  if (/mon(day)? to sat/.test(n)) return [1, 2, 3, 4, 5, 6];
  const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  // "Tuesday, Wednesday & Thursday" names each day it covers.
  return days.flatMap((d, i) => (n.includes(d) ? [i] : []));
}

// Departures per hour for each calendar day, 7 rows of 24. TfL writes 1am after
// a day service as hour 25, so anything past 24 rolls into the next morning.
export function hourTable(schedules, keep, nightly = false) {
  const t = Array.from({ length: 7 }, () => new Array(24).fill(0));
  const filled = new Set();
  // Term-time schedules are listed beside holiday ones; the first for a day wins.
  const order = [...schedules].sort((a, b) => /non-school/i.test(a.n) - /non-school/i.test(b.n));
  for (const s of order) {
    const night = /night/i.test(s.n);
    for (const d of daysFor(s.n)) {
      const key = d + (night ? 'n' : 'd');
      if (filled.has(key)) continue;
      filled.add(key);
      for (const [h, , iv] of s.kj) {
        if (keep && !keep(iv)) continue;
        t[(d + (h >= 24 ? 1 : 0)) % 7][h % 24]++;
      }
    }
  }
  // Night buses run every night. Where the feed lists only some, copy one over.
  if (nightly && filled.size) {
    const like = [2, 3, 1, 4, 0, 6, 5].find((d) => filled.has(d + 'n'));
    if (like !== undefined) for (let d = 0; d < 7; d++) if (!filled.has(d + 'n')) for (let h = 0; h < 7; h++) t[(d + 1) % 7][h] ||= t[(like + 1) % 7][h];
    return t;
  }
  const has = (d) => filled.has(d + 'd') || filled.has(d + 'n');
  // Holiday weeks drop days from the feed. Borrow the nearest similar day.
  if (filled.size && !has(0) && has(6) && filled.has('6d')) t[0] = t[6].slice();
  if (filled.size && !has(6) && has(0) && filled.has('0d')) t[6] = t[0].slice();
  for (const d of [1, 2, 3, 4, 5]) {
    if (!has(d)) {
      const like = [2, 3, 1, 4, 5].find(has);
      if (like !== undefined) t[d] = t[like].slice();
    }
  }
  return t;
}

// TfL gives whole minutes since the first stop. Spread them over the real road
// distance so two stops 150 m apart do not read as 0 or 60 seconds.
export function smoothRide(cumMin, dist) {
  const n = dist.length;
  const D = [0];
  for (let i = 1; i < n; i++) D.push(D[i - 1] + dist[i]);
  const total = cumMin ? cumMin[n - 1] * 60 : D[n - 1] / 3.6;
  const ride = [0];
  for (let i = 1; i < n; i++) {
    if (!cumMin) { ride.push(dist[i] / 3.6); continue; }
    const a = Math.max(0, i - 4), b = Math.min(n - 1, i + 3);
    const secs = Math.max((cumMin[b] - cumMin[a]) * 60, 20);
    const pace = secs / Math.max(D[b] - D[a], 50);
    ride.push(Math.min(Math.max(dist[i] * pace, dist[i] / 18), 900));
  }
  const sum = ride.reduce((x, y) => x + y, 0) || 1;
  return ride.map((r) => Math.max(0, Math.round((r * total) / sum)));
}

// ---- geometry --------------------------------------------------------------

function parseLines(ls) {
  return (ls || []).flatMap((s) => {
    const v = typeof s === 'string' ? JSON.parse(s) : s;
    return v.map((line) => line.map(([lon, lat]) => [lat, lon]));
  }).filter((l) => l.length > 1);
}

// Walks along a line and finds where each stop sits, never going backwards.
function alongLine(line, stops) {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + metres(line[i - 1], line[i]));
  let from = 0, err = 0;
  const at = [];
  for (let k = 0; k < stops.length; k++) {
    const s = stops[k];
    const left = stops.length - k;
    let best = Infinity, bestAt = cum[from], bestI = from;
    const reach = from + Math.ceil(((line.length - from) / left) * 6) + 40;
    for (let i = from; i < Math.min(line.length - 1, reach); i++) {
      const [ay, ax] = line[i], [by, bx] = line[i + 1];
      const kx = Math.cos((ay * Math.PI) / 180);
      const vx = (bx - ax) * kx, vy = by - ay, wx = (s[1] - ax) * kx, wy = s[0] - ay;
      const L = vx * vx + vy * vy;
      const t = L ? Math.min(1, Math.max(0, (wx * vx + wy * vy) / L)) : 0;
      const d = Math.hypot(wx - t * vx, wy - t * vy) * 111320;
      if (d < best - 0.5) { best = d; bestAt = cum[i] + t * (cum[i + 1] - cum[i]); bestI = i; }
    }
    if (at.length && bestAt < at[at.length - 1]) bestAt = at[at.length - 1];
    at.push(bestAt); from = bestI; err += Math.min(best, 400);
  }
  return { at, err: err / stops.length };
}

// ---- packing ---------------------------------------------------------------

export function pack(seq, tt, built) {
  const stopIndex = new Map();
  const stops = [];
  const lines = [];
  const shapes = {};
  const report = { lines: 0, patterns: 0, dropped: 0, noTimes: [], noShape: [] };

  const stopNo = (id, info) => {
    if (!stopIndex.has(id)) { stopIndex.set(id, stops.length); stops.push([id, ...info]); }
    return stopIndex.get(id);
  };

  const ids = Object.keys(seq).filter((id) => !SKIP.has(id));
  ids.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

  for (const id of ids) {
    const L = seq[id];
    const inDir = {};
    for (const s of L.sps) (inDir[s.dir] ||= new Set()), s.ids.forEach((x) => inDir[s.dir].add(x));

    let variants = L.olr.map((o) => {
      const share = (d) => (inDir[d] ? o.ids.filter((x) => inDir[d].has(x)).length / o.ids.length : 0);
      const dir = share('outbound') >= share('inbound') ? 'outbound' : 'inbound';
      return { dir, ids: o.ids.filter((x) => L.stops[x]) };
    }).filter((v) => v.ids.length > 1);
    if (!variants.length) {
      variants = L.sps.map((s) => ({ dir: s.dir, ids: s.ids })).filter((v) => v.ids.length > 1);
    }

    // Short workings that sit inside a longer pattern add nothing: the live feed
    // tells us when a bus is turning short.
    variants.sort((a, b) => b.ids.length - a.ids.length);
    const kept = [];
    for (const v of variants) {
      const inside = kept.some((k) => k.dir === v.dir &&
        v.ids.filter((x) => k.ids.includes(x)).length >= v.ids.length * 0.85);
      if (inside) report.dropped++; else kept.push(v);
    }

    const roads = parseLines(L.ls);
    const pats = [];
    const lineShapes = [];
    for (const v of kept) {
      const pts = v.ids.map((x) => [L.stops[x][1], L.stops[x][2]]);
      let road = null;
      for (const r of roads) {
        const fit = alongLine(r, pts);
        if (!road || fit.err < road.err) road = { ...fit, line: r };
      }
      let dist;
      if (road && road.err < 60) {
        dist = road.at.map((a, i) => (i ? Math.max(a - road.at[i - 1], metres(pts[i - 1], pts[i])) : 0));
        lineShapes.push(encodeLine(simplify(road.line, 5)));
      } else {
        report.noShape.push(`${id} ${v.dir}`);
        dist = pts.map((p, i) => (i ? metres(pts[i - 1], p) * 1.25 : 0));
        lineShapes.push(encodeLine(pts));
      }

      // Run times and frequencies come from the timetable at the first stop.
      const T = tt[`${id}|${v.dir}`];
      let cum = null, hours = null;
      if (T) {
        let best = null;
        for (const r of T.routes) for (const iv of r.iv) {
          const at = new Map([[T.from, 0]]);
          iv.s.forEach((x, i) => at.has(x) || at.set(x, iv.t[i]));
          const hit = v.ids.filter((x) => at.has(x)).length / v.ids.length;
          if (!best || hit > best.hit) best = { hit, at, id: +iv.id, r };
        }
        if (best && best.hit > 0.6) {
          cum = v.ids.map((x) => best.at.get(x));
          fillGaps(cum, dist);
          const many = best.r.iv.length > 1 && kept.filter((k) => k.dir === v.dir).length > 1;
          hours = hourTable(best.r.sch, many ? (iv) => iv === best.id : null, /^n\d/i.test(id));
        }
      }
      if (!cum) report.noTimes.push(`${id} ${v.dir}`);
      const ride = smoothRide(cum, dist);
      const length = dist.reduce((x, y) => x + y, 0);
      const last = L.stops[v.ids[v.ids.length - 1]];
      pats.push({
        d: v.dir === 'outbound' ? 0 : 1,
        to: clean(last[0]),
        s: v.ids.map((x) => stopNo(x, L.stops[x])),
        r: ride,
        h: hours,
        timed: !!cum, length,
      });
      report.patterns++;
    }
    if (pats.length) {
      twoWay(pats);
      for (const x of pats) { x.h = packHours(x.h); delete x.timed; delete x.length; }
      lines.push({ id: L.id, name: L.name, p: pats });
      shapes[L.id] = lineShapes;
      report.lines++;
    }
  }

  const names = [...new Set(stops.map((s) => clean(s[1])))];
  const nameNo = new Map(names.map((n, i) => [n, i]));
  let pa = 0, po = 0;
  const thames = JSON.parse(readFileSync(new URL('./thames.json', import.meta.url)));
  const network = {
    built,
    river: thames.river,
    bridges: thames.crossings.flatMap((c) => c.slice(1)),
    names,
    stops: {
      id: stops.map((s) => s[0]).join('|'),
      name: stops.map((s) => nameNo.get(clean(s[1]))),
      lat: stops.map((s) => { const v = Math.round(s[2] * 1e5), d = v - pa; pa = v; return d; }),
      lon: stops.map((s) => { const v = Math.round(s[3] * 1e5), d = v - po; po = v; return d; }),
      letter: stops.map((s) => (/^->/.test(s[4]) ? '' : s[4])).join('|'),
    },
    lines,
  };
  return { network, shapes, report };
}

// A bus that goes out comes back. Where TfL's timetable has a gap in one
// direction (no table at all, or a day missing because that day's buses start
// further along), use the other direction's.
function twoWay(pats) {
  const day = (h, d) => h[d].reduce((x, y) => x + y, 0);
  for (const a of pats) {
    const b = pats.filter((x) => x.d !== a.d && x.h).sort((x, y) => y.s.length - x.s.length)[0];
    if (!b) continue;
    if (!a.h) a.h = b.h.map((r) => r.slice());
    else for (let d = 0; d < 7; d++) if (day(a.h, d) < 3 && day(b.h, d) > 8) a.h[d] = b.h[d].slice();
    if (!a.timed && b.timed) {
      const now = a.r.reduce((x, y) => x + y, 0) || 1, goal = (b.r.reduce((x, y) => x + y, 0) / b.length) * a.length;
      a.r = a.r.map((x) => Math.round((x * goal) / now));
    }
  }
}

function fillGaps(cum, dist) {
  if (cum[0] === undefined) cum[0] = 0;
  for (let i = 1; i < cum.length; i++) {
    if (cum[i] !== undefined && cum[i] >= cum[i - 1]) continue;
    let j = i;
    while (j < cum.length && (cum[j] === undefined || cum[j] < cum[i - 1])) j++;
    const span = dist.slice(i, Math.min(j, cum.length - 1) + 1).reduce((a, b) => a + b, 0) || 1;
    const end = j < cum.length ? cum[j] : cum[i - 1] + span / 216;
    let run = 0;
    for (let k = i; k < Math.min(j, cum.length); k++) {
      run += dist[k];
      cum[k] = cum[i - 1] + ((end - cum[i - 1]) * run) / span;
    }
  }
}

// One character per hour (base 36), one string per distinct day, then which
// string each weekday uses: ["000355…", "000244…", "0111112"]
function packHours(t) {
  if (!t) return null;
  const rows = t.map((d) => d.map((n) => Math.min(35, n).toString(36)).join(''));
  const uniq = [...new Set(rows)];
  return [...uniq, rows.map((r) => uniq.indexOf(r)).join('')];
}

if (process.argv[1]?.endsWith('pack.mjs')) {
  const [raw = 'raw', out = 'web/data'] = process.argv.slice(2);
  const seq = JSON.parse(readFileSync(`${raw}/seq.json`));
  const tt = JSON.parse(readFileSync(`${raw}/tt.json`));
  const built = process.env.BUILT || new Date().toISOString().slice(0, 10);
  const { network, shapes, report } = pack(seq, tt, built);
  // A half-finished download must never replace a good map of London.
  const stops = network.stops.name.length, timed = 1 - report.noTimes.length / report.patterns;
  if (!process.env.ALLOW_PARTIAL && (report.lines < 600 || stops < 17000 || timed < 0.9)) {
    throw new Error(`Refusing to pack ${report.lines} routes, ${stops} stops, ${Math.round(timed * 100)}% with timetables`);
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(`${out}/network.json`, JSON.stringify(network));
  writeFileSync(`${out}/shapes.json`, JSON.stringify(shapes));
  console.log(`${report.lines} routes, ${report.patterns} patterns, ${network.stops.name.length} stops, ${report.dropped} short workings folded in`);
  if (report.noTimes.length) console.log(`${report.noTimes.length} without a timetable:`, report.noTimes.slice(0, 30).join(', '));
  if (report.noShape.length) console.log('no road shape:', report.noShape.join(', '));
}
