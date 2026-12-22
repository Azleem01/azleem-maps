// The route engine. It answers one question for every bus stop in London:
// "if I got on this bus here, with this much of my Hopper hour left, when would
// I reach my destination?" Everything the app says comes from those answers.
//
// It works backwards from the destination. For each stop it stores the expected
// time to the door for every two-minute slice of the hour, so a change of bus is
// only ever counted when you could still tap in for free.

export const HOUR = 3600;
export const SAFE = 180; // never rely on the last three minutes of the hour
const STEP = 120;
export const SLICES = HOUR / STEP + 2; // slice 0: the hour is up, 1..31: time left
const FULL = SLICES - 1;
const CHANGE = 150; // seconds a change of bus has to earn back
const WALK_SPEED = 1.35; // metres per second
const DETOUR = 1.3; // streets are never as short as the straight line
export const WALK = { speed: WALK_SPEED, detour: DETOUR };
const LINK_METRES = 650; // furthest walk considered between two buses

export const slice = (left) => (left < 0 ? 0 : left >= HOUR ? FULL : 1 + ((left / STEP) | 0));

// Bus run times through the day against TfL's single timetable profile, hour by
// hour. Measured from TfL's own planner, then checked on 748 weekday rides: on
// whole trips, nine in ten come within 13% of it.
const PACE = {
  week: [0.72, 0.68, 0.68, 0.68, 0.7, 0.79, 0.92, 1.07, 1.13, 1.09, 1.07, 1.08, 1.09, 1.1, 1.13, 1.2, 1.24, 1.24, 1.2, 1.09, 0.97, 0.91, 0.85, 0.77],
  sat: [0.7, 0.68, 0.68, 0.68, 0.7, 0.74, 0.79, 0.83, 0.87, 0.95, 1.05, 1.12, 1.16, 1.17, 1.17, 1.17, 1.16, 1.16, 1.14, 1.03, 0.93, 0.87, 0.79, 0.72],
  sun: [0.7, 0.68, 0.68, 0.68, 0.7, 0.72, 0.75, 0.79, 0.83, 0.89, 0.97, 1.05, 1.1, 1.12, 1.12, 1.12, 1.1, 1.07, 1, 0.94, 0.89, 0.84, 0.77, 0.71],
};

export function metres(aLat, aLon, bLat, bLon) {
  const k = Math.cos(((aLat + bLat) * Math.PI) / 360);
  const x = (bLon - aLon) * k, y = bLat - aLat;
  return Math.sqrt(x * x + y * y) * 111320;
}

// ---- network ---------------------------------------------------------------

export function decode(raw) {
  const ids = raw.stops.id.split('|');
  const letters = raw.stops.letter.split('|');
  const N = ids.length;
  const lat = new Float64Array(N), lon = new Float64Array(N);
  let a = 0, o = 0;
  for (let i = 0; i < N; i++) {
    a += raw.stops.lat[i]; o += raw.stops.lon[i];
    lat[i] = a / 1e5; lon[i] = o / 1e5;
  }
  const lines = [], pats = [];
  let M = 0;
  raw.lines.forEach((l, li) => {
    lines.push({ id: l.id, name: l.name, night: /^n\d/i.test(l.id) });
    l.p.forEach((p, k) => { pats.push({ line: li, k, dir: p.d, to: p.to, off: M, len: p.s.length, h: hours(p.h) }); M += p.s.length; });
  });
  const pStop = new Int32Array(M), base = new Float32Array(M), ePat = new Int32Array(M);
  let e = 0, pi = 0;
  for (const l of raw.lines) for (const p of l.p) {
    let c = 0;
    for (let i = 0; i < p.s.length; i++, e++) { c += p.r[i]; pStop[e] = p.s[i]; base[e] = c; ePat[e] = pi; }
    pi++;
  }
  // Which route positions call at each stop.
  const sOff = new Int32Array(N + 1);
  for (let i = 0; i < M; i++) sOff[pStop[i] + 1]++;
  for (let i = 0; i < N; i++) sOff[i + 1] += sOff[i];
  const at = sOff.slice(), sEnt = new Int32Array(M);
  for (let i = 0; i < M; i++) sEnt[at[pStop[i]]++] = i;

  const net = {
    built: raw.built, N, M, ids, letters, lat, lon, lines, pats, pStop, base, ePat, sOff, sEnt,
    name: (i) => raw.names[raw.stops.name[i]],
    index: new Map(ids.map((x, i) => [x, i])),
    byLine: new Map(lines.map((l) => [l.id, []])),
    river: raw.river ? river(raw.river, raw.bridges) : null,
  };
  pats.forEach((p, i) => net.byLine.get(lines[p.line].id).push(i));
  net.grid = grid(net);
  net.links = links(net);
  return net;
}

function hours(h) {
  if (!h) return null;
  const map = h[h.length - 1];
  return Array.from({ length: 7 }, (_, d) => Uint8Array.from(h[+map[d]], (c) => parseInt(c, 36)));
}

const CELL = 0.004; // about 445 m north to south
function grid(net) {
  const g = new Map();
  for (let i = 0; i < net.N; i++) {
    const k = ((net.lat[i] / CELL) | 0) * 100000 + Math.floor(net.lon[i] / CELL) + 50000;
    let c = g.get(k); if (!c) g.set(k, (c = [])); c.push(i);
  }
  return g;
}

export function stopsNear(net, lat, lon, radius) {
  const out = [];
  const dy = radius / 111320, dx = dy / Math.cos((lat * Math.PI) / 180);
  for (let y = ((lat - dy) / CELL) | 0; y <= (((lat + dy) / CELL) | 0); y++) {
    for (let x = Math.floor((lon - dx) / CELL); x <= Math.floor((lon + dx) / CELL); x++) {
      const c = net.grid.get(y * 100000 + x + 50000);
      if (c) for (const i of c) {
        const d = metres(lat, lon, net.lat[i], net.lon[i]);
        if (d <= radius) out.push([i, d]);
      }
    }
  }
  return out.sort((p, q) => p[1] - q[1]);
}

// ---- walking ---------------------------------------------------------------

function river(line, bridges) {
  return { line, bridges };
}
const side = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

export function crossesRiver(net, aLat, aLon, bLat, bLon) {
  if (!net.river) return false;
  const L = net.river.line;
  const x0 = Math.min(aLon, bLon), x1 = Math.max(aLon, bLon), y0 = Math.min(aLat, bLat), y1 = Math.max(aLat, bLat);
  let n = 0;
  for (let i = 0; i + 3 < L.length; i += 2) {
    const py = L[i], px = L[i + 1], qy = L[i + 2], qx = L[i + 3];
    if (Math.max(px, qx) < x0 || Math.min(px, qx) > x1 || Math.max(py, qy) < y0 || Math.min(py, qy) > y1) continue;
    const d1 = side(px, py, qx, qy, aLon, aLat), d2 = side(px, py, qx, qy, bLon, bLat);
    const d3 = side(aLon, aLat, bLon, bLat, px, py), d4 = side(aLon, aLat, bLon, bLat, qx, qy);
    if (d1 * d2 < 0 && d3 * d4 < 0) n++;
  }
  return n % 2 === 1;
}

// Estimated seconds on foot. Across the Thames it goes by way of a bridge or
// foot tunnel, never straight over the water.
export function walkSecs(net, aLat, aLon, bLat, bLon) {
  let d = metres(aLat, aLon, bLat, bLon);
  if (d > 100 && crossesRiver(net, aLat, aLon, bLat, bLon)) {
    d = Infinity;
    const br = net.river.bridges;
    for (let i = 0; i + 3 < br.length; i += 4) {
      const way = (sy, sx, ty, tx) => metres(aLat, aLon, sy, sx) + metres(sy, sx, ty, tx) / DETOUR + metres(ty, tx, bLat, bLon);
      d = Math.min(d, way(br[i], br[i + 1], br[i + 2], br[i + 3]), way(br[i + 2], br[i + 3], br[i], br[i + 1]));
    }
  }
  return 20 + (d * DETOUR) / WALK_SPEED;
}

function links(net) {
  const { N } = net;
  const off = new Int32Array(N + 1);
  const to = [], secs = [];
  for (let i = 0; i < N; i++) {
    for (const [j] of stopsNear(net, net.lat[i], net.lon[i], LINK_METRES)) {
      if (j === i) { to.push(i); secs.push(0); continue; }
      const w = walkSecs(net, net.lat[i], net.lon[i], net.lat[j], net.lon[j]);
      if (w > 900) continue;
      to.push(j); secs.push(Math.round(w));
    }
    off[i + 1] = to.length;
  }
  return { off, to: Int32Array.from(to), secs: Uint16Array.from(secs) };
}

// ---- time of day -----------------------------------------------------------

// London wall clock for a timestamp. `day` is the timetable to use, so a bank
// holiday counts as a Sunday; `date` is month and day, like 1225.
const LONDON = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const clocks = new Map();
export function londonClock(ms) {
  const key = Math.floor(ms / 60_000);
  let c = clocks.get(key);
  if (!c) {
    const p = Object.fromEntries(LONDON.formatToParts(new Date(ms)).map((x) => [x.type, +x.value]));
    const holiday = bankHoliday(p.year, p.month, p.day);
    c = { day: holiday ? 0 : new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay(), hour: p.hour + p.minute / 60, date: p.month * 100 + p.day, holiday };
    if (clocks.size > 400) clocks.clear();
    clocks.set(key, c);
  }
  return c;
}

export function bankHoliday(y, m, d) {
  const on = (mm, dd) => new Date(Date.UTC(y, mm - 1, dd)).getUTCDay();
  const today = on(m, d), date = m * 100 + d;
  if (date === 101 || date === 1226) return true;
  if (m === 1 && today === 1 && d <= 3) return true; // New Year's Day fell on the weekend
  if (m === 5 && today === 1 && (d <= 7 || d >= 25)) return true;
  if (m === 8 && today === 1 && d >= 25) return true;
  if (m === 12 && (d === 27 || d === 28)) { const xmas = on(12, 25); return xmas === 6 ? true : xmas === 5 ? d === 28 : xmas === 0 ? d === 27 : false; }
  // Easter, by the usual rule. Good Friday is two days before, Monday the day after.
  const a = y % 19, b = (y / 100) | 0, c = y % 100, e = (19 * a + b - ((b / 4) | 0) - (((b - (((b + 8) / 25) | 0) + 1) / 3) | 0) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * ((c / 4) | 0) - e - (c % 4)) % 7, n = e + l - 7 * (((a + 11 * e + 22 * l) / 451) | 0) + 114;
  const easter = Date.UTC(y, ((n / 31) | 0) - 1, (n % 31) + 1), gap = (Date.UTC(y, m - 1, d) - easter) / 86_400_000;
  return gap === -2 || gap === 1;
}

export function paceAt(ms) {
  const { day, hour } = londonClock(ms);
  const t = day === 0 ? PACE.sun : day === 6 ? PACE.sat : PACE.week;
  const h = hour | 0, f = hour - h;
  return t[h] * (1 - f) + t[(h + 1) % 24] * f;
}

function perHour(pat, line, day, hour) {
  while (hour < 0) { hour += 24; day = (day + 6) % 7; }
  while (hour >= 24) { hour -= 24; day = (day + 1) % 7; }
  // No timetable anywhere: guess, but never guess at a school or weekly bus.
  if (!pat.h) return /^[69]\d\d$/.test(line.id) ? 0 : line.night ? (hour < 5 ? 2 : 0) : hour >= 5.5 ? 4 : 0;
  const h = hour | 0, f = hour - h;
  const now = pat.h[day][h];
  // Near the end of an hour the next hour's service is what you will meet.
  if (f > 0.67) { const nx = h === 23 ? pat.h[(day + 1) % 7][0] : pat.h[day][h + 1]; return Math.max(now * 0.5, nx); }
  return now;
}

// Buses per hour passing route position e at a given moment.
export function often(net, env, e, ms) {
  const { day, hour, date } = londonClock(ms);
  if (date === 1225) return 0;
  const p = net.pats[net.ePat[e]];
  return perHour(p, net.lines[p.line], day, hour - env.ride[e] / 3600);
}

// Buses per hour passing every route position, at four points in the next hour.
const LOOKS = [300, 1200, 2400, 3600];
export function conditions(net, ms, factor = 1) {
  const pace = paceAt(ms + 1500_000) * factor;
  const { day, hour, date } = londonClock(ms);
  const ride = new Float32Array(net.M);
  const freq = LOOKS.map(() => new Float32Array(net.M));
  for (const p of net.pats) {
    const line = net.lines[p.line];
    const f = line.night ? factor : pace;
    for (let e = p.off; e < p.off + p.len; e++) {
      ride[e] = net.base[e] * f;
      for (let k = 0; k < LOOKS.length; k++) freq[k][e] = perHour(p, line, day, hour + (LOOKS[k] - ride[e]) / 3600);
    }
  }
  // Nothing runs from midnight on Christmas Eve until Boxing Day.
  LOOKS.forEach((secs, k) => { if (date === 1225 || (date === 1224 && hour + secs / 3600 >= 24)) freq[k].fill(0); });
  return { ms, pace, ride, freq };
}
const look = (gone) => (gone < 750 ? 0 : gone < 1800 ? 1 : gone < 3000 ? 2 : 3);

// ---- the backwards pass ----------------------------------------------------

// egress[s]: seconds on foot from stop s to the door, or Infinity.
// restart[s]: with a second fare allowed, the cost of starting a new hour at s.
export function solve(net, env, egress, restart = null) {
  const { N, M, pats, pStop, sOff, sEnt, links: K } = net;
  const { ride, freq } = env;
  const S = SLICES;
  const A = new Float32Array(N * S).fill(Infinity); // just got off at s
  const W = new Float32Array(N * S).fill(Infinity); // about to wait at s
  const V = new Float32Array(M * S).fill(Infinity); // on board at route position e
  const shut = env.shut || new Uint8Array(N); // closed stops: nobody gets on or off

  for (let s = 0; s < N; s++) if (!shut[s]) A[s * S] = restart ? Math.min(egress[s], restart[s]) : egress[s];

  const cand = new Int32Array(64), val = new Float64Array(64);
  for (let b = 1; b < S; b++) {
    const left = (b - 1) * STEP;
    const fq = freq[look(HOUR - left)];

    if (b > 1) for (let s = 0; s < N; s++) {
      if (shut[s]) continue;
      const r = wait(sOff[s], sOff[s + 1], b, left, fq);
      if (r < Infinity) W[s * S + b] = r + CHANGE;
    }

    for (let s = 0; s < N; s++) {
      if (shut[s]) continue;
      let best = A[s * S];
      for (let k = K.off[s]; k < K.off[s + 1]; k++) {
        const w = K.secs[k], l2 = left - w;
        if (l2 < 0) continue;
        const v = w + W[K.to[k] * S + 1 + ((l2 / STEP) | 0)];
        if (v < best) best = v;
      }
      A[s * S + b] = best;
    }

    for (let p = 0; p < pats.length; p++) {
      const a = pats[p].off, z = a + pats[p].len;
      for (let e = a; e < z - 1; e++) {
        let best = Infinity;
        const r0 = ride[e];
        for (let j = e + 1; j < z; j++) {
          const r = ride[j] - r0;
          if (r >= best) break;
          const l2 = left - r;
          const v = r + A[pStop[j] * S + (l2 < 0 ? 0 : 1 + ((l2 / STEP) | 0))];
          if (v < best) best = v;
        }
        V[e * S + b] = best;
      }
    }
  }

  // Expected wait plus ride when any of several buses will do. Adding a bus to
  // the set shortens the wait, so a slower bus earns its place only if it helps.
  function wait(from, to, b, left, fq) {
    let use = b - 1, out = Infinity;
    for (let round = 0; round < 2; round++) {
      let n = 0;
      for (let i = from; i < to && n < 64; i++) {
        const e = sEnt[i];
        if (!fq[e]) continue;
        const v = V[e * S + use];
        if (v === Infinity) continue;
        let j = n++;
        while (j > 0 && val[j - 1] > v) { val[j] = val[j - 1]; cand[j] = cand[j - 1]; j--; }
        val[j] = v; cand[j] = e;
      }
      if (!n) return round ? out : Infinity;
      let rate = 0, sum = 0, top = 0, best = Infinity, w = 0;
      for (let i = 0; i < n; i++) {
        if (val[i] >= best) break;
        const f = fq[cand[i]] / 3600;
        const rate2 = rate + f, sum2 = sum + val[i] * f, top2 = Math.max(top, f);
        const w2 = 1 / (rate2 + top2);
        const u = w2 + sum2 / rate2;
        if (u >= best) break;
        best = u; rate = rate2; sum = sum2; top = top2; w = w2;
      }
      out = best;
      const l2 = left - (w * 1.25 + 30);
      if (l2 < 0) return Infinity;
      const need = 1 + ((l2 / STEP) | 0);
      if (need >= use) return out;
      use = need;
    }
    return out;
  }

  return { A, W, V, egress, restart, env };
}

// Time left just after paying, with the safety margin taken off.
export const START = slice(HOUR - SAFE);

// Cost of paying again at each stop: walk to any stop nearby and start afresh.
export function restarts(net, sol) {
  const { N, links: K } = net;
  const out = new Float32Array(N).fill(Infinity);
  for (let s = 0; s < N; s++) for (let k = K.off[s]; k < K.off[s + 1]; k++) {
    const v = K.secs[k] + sol.W[K.to[k] * SLICES + START];
    if (v < out[s]) out[s] = v;
  }
  return out;
}

// ---- reading the answers ---------------------------------------------------

// Seconds from boarding at position e to the door. `last` is the furthest
// position this particular bus goes, for buses that turn short.
export function onBoard(net, sol, e, left, last = Infinity) {
  const p = net.pats[net.ePat[e]];
  const z = Math.min(p.off + p.len - 1, last);
  const { ride } = sol.env;
  let best = Infinity, off = -1;
  for (let j = e + 1; j <= z; j++) {
    const r = ride[j] - ride[e];
    if (r >= best) break;
    const v = r + sol.A[net.pStop[j] * SLICES + slice(left - r)];
    if (v < best - 1) { best = v; off = j; }
  }
  return { secs: best, off };
}

// From the moment you step off at stop s: walk to the door, or change.
export function afterAlight(net, sol, s, left) {
  const K = net.links;
  let best = sol.egress[s], go = { walk: best, door: true };
  if (left >= 0) for (let k = K.off[s]; k < K.off[s + 1]; k++) {
    const w = K.secs[k];
    if (left - w < 0) continue;
    const v = w + sol.W[K.to[k] * SLICES + slice(left - w)];
    if (v < best) { best = v; go = { walk: w, stop: K.to[k], door: false }; }
  }
  if (sol.restart && sol.restart[s] < best) {
    best = sol.restart[s]; go = { walk: 0, pay: true, stop: s, door: false };
  }
  return { secs: best, ...go };
}

// Every bus worth getting on at a stop, best first, with the wait to expect.
export function worthTaking(net, sol, s, left) {
  const fq = sol.env.freq[look(HOUR - Math.max(0, left))];
  const list = [];
  for (let i = net.sOff[s]; i < net.sOff[s + 1]; i++) {
    const e = net.sEnt[i];
    if (!fq[e]) continue;
    const v = sol.V[e * SLICES + slice(left - 60)];
    if (v < Infinity) list.push({ e, v, f: fq[e] / 3600 });
  }
  list.sort((x, y) => x.v - y.v);
  let rate = 0, sum = 0, top = 0, best = Infinity, w = 0;
  const set = [];
  for (const c of list) {
    const r2 = rate + c.f, s2 = sum + c.v * c.f, t2 = Math.max(top, c.f), w2 = 1 / (r2 + t2), u = w2 + s2 / r2;
    if (u >= best) break;
    best = u; rate = r2; sum = s2; top = t2; w = w2; set.push(c);
  }
  return { set, wait: w, secs: best };
}

// The full plan from boarding position e, as legs, using expected times.
export function follow(net, sol, e, start, left, last = Infinity, depth = 0) {
  const legs = [];
  let t = start;
  for (; depth < 6; depth++) {
    const { off } = onBoard(net, sol, e, left, last);
    if (off < 0) return null;
    const r = sol.env.ride[off] - sol.env.ride[e];
    legs.push({ kind: 'bus', from: e, to: off, start: t, secs: r, left });
    t += r; left -= r; last = Infinity;
    const next = afterAlight(net, sol, net.pStop[off], left);
    if (next.secs === Infinity) return null;
    if (next.door) { legs.push({ kind: 'walk', from: net.pStop[off], to: null, start: t, secs: next.walk }); t += next.walk; return { legs, end: t }; }
    if (next.walk) legs.push({ kind: 'walk', from: net.pStop[off], to: next.stop, start: t, secs: next.walk });
    t += next.walk; left -= next.walk;
    if (next.pay) return { legs, end: t + next.secs, pay: next.stop };
    const any = worthTaking(net, sol, next.stop, left);
    if (!any.set.length) return null;
    legs.push({ kind: 'wait', at: next.stop, start: t, secs: any.wait, any: any.set.map((c) => c.e), left });
    t += any.wait + CHANGE; left -= any.wait + CHANGE;
    e = any.set[0].e;
  }
  return null;
}
