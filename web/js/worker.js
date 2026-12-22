// Runs the planner off the main thread so the map never stutters. The page
// sends a request; answers come back in stages, the timetable first and then
// live buses as TfL replies.

import * as E from './engine.js';
import * as T from './tfl.js';
import { Planner, FARE } from './planner.js';

let planner = null;
let ready = null;
let job = 0; // only the newest plan may answer

const say = (type, data, id) => postMessage({ type, id, ...data });

async function boot(base) {
  const net = E.decode(await (await fetch(new URL('data/network.json', base))).json());
  planner = new Planner(net, null);
  closures();
  fetch(new URL('data/shapes.json', base)).then((r) => r.json()).then((s) => { planner.shapes = s; say('shapes', {}); }).catch(() => {});
  return { built: net.built, stops: net.N, lines: net.lines.length };
}

// Closed stops, refreshed every 20 minutes. Never more than a moment's wait.
let asked = 0, closing = null;
function closures() {
  if (Date.now() - asked > 20 * 60_000) {
    asked = Date.now();
    closing = T.closures().then((list) => planner.setClosures(list)).catch(() => { asked -= 19 * 60_000; });
  }
  return Promise.race([closing, new Promise((r) => setTimeout(r, 700))]);
}

onmessage = async ({ data }) => {
  const { type, id } = data;
  try {
    if (type === 'boot') {
      ready = boot(data.base);
      say('ready', await ready, id);
      return;
    }
    if (type === 'key') { T.setKey(data.key); return; }
    await ready;
    if (type === 'plan') await plan(data, id);
    else if (type === 'glance') say('glance', { list: data.to.map((to) => glance(data, to)) }, id);
    else if (type === 'stops') say('stops', { list: findStops(data.q, data.near) }, id);
    else if (type === 'track') say('track', await track(data), id);
    else if (type === 'draw') await draw(data, id);
    else if (type === 'where') say('where', { at: whereAre(data.rows) }, id);
    else if (type === 'ahead') say('ahead', ahead(data), id);
    else if (type === 'walk') say('walk', await T.walkPath(data.a, data.b), id);
    else if (type === 'cancel') job++;
  } catch (err) {
    say('error', { message: err.message, busy: err instanceof T.Busy }, id);
  }
};

const minutes = (s) => Math.round(s / 60);

function request(d, to = d.to) {
  const at = d.at || Date.now();
  const later = at - Date.now() > 6 * 3600_000; // today's cap says nothing about tomorrow
  return {
    from: d.from, to, at, maxWalk: d.maxWalk || 1800, capped: !!d.capped && !later,
    left: d.hourEnd && d.hourEnd > at ? (d.hourEnd - at) / 1000 : null, layers: 1,
  };
}

// A quick door-to-door figure for the places list.
function glance(d, to) {
  const req = request(d, to);
  const walk = E.walkSecs(planner.net, req.from.lat, req.from.lon, to.lat, to.lon);
  if (walk <= 420) return { id: to.id, here: true, secs: walk };
  const best = planner.options(req)[0];
  if (walk <= req.maxWalk && (!best || best.fare > 0)) return { id: to.id, secs: walk, fare: 0, walk: true };
  return best ? { id: to.id, secs: best.total, fare: best.fare } : { id: to.id, none: true };
}

async function plan(d, id) {
  const mine = ++job;
  const stale = () => mine !== job;
  const P = planner, { net } = P;
  const live = !d.arriveBy && (!d.at || Math.abs(d.at - Date.now()) < 90_000);
  const at = d.arriveBy ? leaveFor(request({ ...d, hourEnd: 0, capped: false }), d.arriveBy) : d.at;
  let req = request({ ...d, at });

  // Street walking times sharpen both ends. Start on them straight away.
  const streets = Promise.all([walkTimes(req.from), walkTimes(req.to)]).catch(() => null);

  const direct = E.walkSecs(net, req.from.lat, req.from.lon, req.to.lat, req.to.lon);
  const onFoot = direct <= req.maxWalk ? direct : null;
  if (christmas(req.at)) return say('plan', { stage: 'none', at: req.at, onFoot, reason: 'christmas' }, id);
  await closures();
  let found = P.first(req);
  if (stale()) return;
  if (!found) return say('plan', { stage: 'none', at: req.at, onFoot, ...whyNot(req) }, id);
  req.layers = found.layer;
  say('plan', { ...pack(req, found.plan), stage: 'timetable', onFoot, waiting: live }, id);

  const near = await Promise.race([streets, new Promise((r) => setTimeout(r, 4500, null))]);
  if (near) {
    req = { ...req, from: { ...req.from, streets: near[0] }, to: { ...req.to, streets: near[1] } };
    found = P.first(req) || found;
    req.layers = found.layer;
  }
  if (stale()) return;
  if (!live) return say('plan', { ...pack(req, found.plan), stage: 'planned', onFoot }, id);

  const stops = P.watch(found.options);
  await P.readBoards(stops);
  if (stale()) return;
  if (stops.every((s) => !P.boards.get(s)?.list)) {
    const why = P.boards.get(stops[0])?.err || '';
    return say('plan', { ...pack(req, found.plan), stage: 'offline', onFoot, why }, id);
  }
  await P.readRuns(soon(stops)).catch(() => {});
  if (stale()) return;

  // First verdict, then again once the boards at the change stops are in.
  let advice = P.advise(req, P.judge(req, stops));
  const changes = [];
  for (const b of (advice?.groups || []).flatMap((g) => g.rows)) for (const l of b.legs) {
    if (l.kind === 'wait' && !changes.includes(l.at) && l.start - Date.now() < 27 * 60_000) changes.push(l.at);
  }
  if (changes.length) {
    await P.readBoards(changes.slice(0, 3), 40_000);
    await P.readRuns(soon(changes.slice(0, 3)), 40_000).catch(() => {});
    if (stale()) return;
    advice = P.advise(req, P.judge(req, stops));
  }
  if (!advice) return say('plan', { ...pack(req, found.plan), stage: 'quiet', onFoot }, id);
  say('plan', { ...pack(req, advice), stage: 'live', onFoot }, id);

  // On a long trip, say what a second fare would save. You decide.
  const soonest = Math.min(...advice.groups[0].rows.map((r) => r.arrive));
  if (!d.quiet && advice.fare === FARE.single && !advice.faster && soonest - Date.now() > 75 * 60_000) {
    const one = P.options(req)[0], two = P.options(req, 2)[0];
    const saves = one && two ? one.total - two.total : 0;
    if (saves > 20 * 60 && !stale()) say('extra', { faster: { fare: 2 * FARE.single, arrive: soonest - saves * 1000, saves } }, id);
  }

  // Anything TfL has to say about these routes.
  const top = advice.groups[0].rows.filter((b) => b.take).slice(0, 4);
  const lines = [...new Set(top.flatMap((b) => b.legs.filter((l) => l.kind === 'bus').map((l) => net.lines[l.line].id)))];
  if (!d.quiet) {
    const notices = await T.lineNotices(lines).catch(() => []);
    if (!stale()) say('notices', { notices }, id);
  }
}

const soon = (stops) => stops
  .flatMap((s) => planner.boards.get(s)?.list || [])
  .filter((b) => b.due - Date.now() < 25 * 60_000)
  .sort((a, b) => a.due - b.due).map((b) => b.vehicle)
  .filter((v, i, all) => all.indexOf(v) === i).slice(0, 24);

function pack(req, advice) {
  const P = planner;
  return {
    at: Date.now(), leave: req.at, fare: advice.fare, faster: advice.faster, closed: P.closedNear(req, advice.groups),
    groups: advice.groups.map((g) => ({
      stop: P.stopInfo(g.s), walk: g.walk, best: g.best,
      buses: g.rows.map((r) => P.describe(r)),
      others: P.others(req, g.s, g.lines),
    })),
  };
}

// Latest time to set off and still be there by `by`, with 4 minutes and a bit
// more on longer trips held back for traffic.
function leaveFor(req, by) {
  let at = by - 60 * 60_000;
  for (let i = 0; i < 4; i++) {
    const o = planner.options({ ...req, at })[0];
    const need = (o ? o.total : 5400) * 1060 + 4 * 60_000;
    const next = by - need;
    if (Math.abs(next - at) < 60_000) break;
    at = next;
  }
  return at;
}

const walkCache = new Map();
async function walkTimes(p) {
  const { net } = planner;
  const key = `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;
  if (walkCache.has(key)) return walkCache.get(key);
  const near = E.stopsNear(net, p.lat, p.lon, 1900).slice(0, 98);
  if (!near.length) return new Map();
  const secs = await T.walkTable([p.lat, p.lon], near.map(([s]) => [net.lat[s], net.lon[s]]));
  const map = new Map(near.map(([s], i) => [s, secs[i]]).filter(([, w]) => w !== null));
  if (walkCache.size > 30) walkCache.delete(walkCache.keys().next().value);
  walkCache.set(key, map);
  return map;
}

// TfL runs nothing at all on 25 December.
const christmas = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'numeric' }).format(new Date(ms)) === '25/12';

function whyNot(req) {
  const { net } = planner;
  const closest = (p) => {
    let best = Infinity, at = -1;
    for (let i = 0; i < net.N; i++) { const d = E.metres(p.lat, p.lon, net.lat[i], net.lon[i]); if (d < best) { best = d; at = i; } }
    return { stop: planner.stopInfo(at), metres: best };
  };
  const a = closest(req.from), b = closest(req.to);
  if (a.metres > 2000) return { reason: 'from', near: a };
  if (b.metres > 2000) return { reason: 'to', near: b };
  // Asleep, then. Look for the first departure that works.
  for (let t = req.at + 20 * 60_000; t < req.at + 9 * 3600_000; t += 20 * 60_000) {
    if (planner.options({ ...req, at: t, left: null }).length) return { reason: 'night', next: t };
  }
  return { reason: 'far' };
}

function findStops(q, near) {
  const { net } = planner;
  const words = q.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const best = new Map();
  for (let i = 0; i < net.N; i++) {
    const n = net.name(i).toLowerCase();
    if (!words.every((w) => n.includes(w))) continue;
    const d = near ? E.metres(near.lat, near.lon, net.lat[i], net.lon[i]) : 0;
    const score = (n.startsWith(words[0]) ? 0 : 4000) + d;
    const have = best.get(n);
    if (!have || score < have.score) best.set(n, { i, score });
  }
  return [...best.values()].sort((a, b) => a.score - b.score).slice(0, 6).map(({ i }) => planner.stopInfo(i));
}

// ---- drawing a journey ---------------------------------------------------------

const lineOf = (a, b) => [[a.lon, a.lat], [b.lon, b.lat]];
const walkPaths = new Map();

// Road-following lines for one journey. `paid` is the part inside the Hopper
// hour, which the map draws in yellow. Street-level walking lines follow in a
// second message once they arrive.
async function draw(d, id) {
  const mine = d.token;
  const legs = [];
  const { row, from, to } = d;
  const tap = row.legs[0].start;
  const end = row.legs[0].hourEnd ?? tap + E.HOUR * 1000;
  if (from && row.walk > 45) legs.push({ kind: 'walk', a: from, b: row.stop, path: lineOf(from, row.stop), paid: null });
  for (const l of row.legs) {
    if (l.kind === 'bus') {
      const r = planner.road(l.e, l.off);
      legs.push({ kind: 'bus', night: l.line.night, name: l.line.name, path: r.path, stops: r.stops, paid: cut(l, r, l.hourEnd ?? end) });
    } else if (l.kind === 'walk') {
      const b = l.to || to;
      if (E.metres(l.from.lat, l.from.lon, b.lat, b.lon) < 25) continue;
      legs.push({ kind: 'walk', a: l.from, b, path: lineOf(l.from, b), paid: null });
    }
  }
  say('draw', { legs, token: mine }, id);
  let better = false;
  for (const l of legs) {
    if (l.kind !== 'walk') continue;
    const k = [l.a.lat, l.a.lon, l.b.lat, l.b.lon].map((x) => x.toFixed(4)).join();
    if (!walkPaths.has(k)) {
      try { walkPaths.set(k, (await T.walkPath([l.a.lat, l.a.lon], [l.b.lat, l.b.lon])).path); } catch { continue; }
      if (walkPaths.size > 60) walkPaths.delete(walkPaths.keys().next().value);
    }
    const p = walkPaths.get(k);
    if (p?.length > 1) { l.path = p; better = true; }
  }
  if (better) say('draw', { legs, token: mine }, id);
}

// The part of a ride that falls before the hour runs out.
function cut(l, road, hourEnd) {
  if (!hourEnd || hourEnd >= l.end) return road.path;
  if (hourEnd <= l.start) return null;
  const { net } = planner;
  const share = (hourEnd - l.start) / (l.end - l.start);
  const goal = net.base[l.e] + (net.base[l.off] - net.base[l.e]) * share;
  let j = l.e;
  while (j < l.off && net.base[j + 1] <= goal) j++;
  const part = j > l.e ? planner.road(l.e, j).path : [];
  if (j < l.off) {
    const seg = planner.road(j, j + 1).path;
    const f = (goal - net.base[j]) / Math.max(1, net.base[j + 1] - net.base[j]);
    part.push(...along(seg, f, true));
  }
  return part.length > 1 ? part : null;
}

// The first fraction f of a line, or just the point there.
function along(path, f, whole = false) {
  const len = [0];
  for (let i = 1; i < path.length; i++) len.push(len[i - 1] + E.metres(path[i - 1][1], path[i - 1][0], path[i][1], path[i][0]));
  const goal = len[len.length - 1] * Math.min(1, Math.max(0, f));
  let i = 1;
  while (i < path.length - 1 && len[i] < goal) i++;
  const t = (goal - len[i - 1]) / Math.max(0.1, len[i] - len[i - 1]);
  const p = [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * t, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * t];
  return whole ? [...path.slice(0, i), p] : p;
}

// Rough position of each bus: TfL gives times at stops, not coordinates, so
// place it between the last stop and the next by how long it has to go.
function whereAre(rows) {
  const { net } = planner;
  const out = {};
  for (const r of rows) {
    const run = planner.runs.get(r.vehicle);
    if (!run?.list.length || Date.now() - run.at > 90_000) continue;
    const P = net.pats[net.ePat[r.e]];
    const next = run.list.find((p) => p.due > Date.now());
    if (!next) continue;
    const s = net.index.get(next.stop);
    let j = -1;
    for (let k = P.off; k < P.off + P.len; k++) if (net.pStop[k] === s) { j = k; if (k >= r.e - 40) break; }
    if (j <= P.off) continue;
    const gap = Math.max(20, (net.base[j] - net.base[j - 1]) * E.paceAt(Date.now()) * planner.traffic);
    const f = 1 - Math.min(1, (next.due - Date.now()) / 1000 / gap);
    out[r.key] = along(planner.road(j - 1, j).path, f);
  }
  return out;
}

// Names and places of the stops ahead on a ride, for the alarm.
function ahead({ e, off }) {
  const out = [];
  for (let j = e; j <= off; j++) out.push(planner.stopInfo(planner.net.pStop[j]));
  return { stops: out };
}

// ---- on the bus --------------------------------------------------------------

// Where the bus is now, how many stops are left, and whether the plan still
// holds with the time remaining on the hour.
async function track(d) {
  const P = planner, { net } = P;
  const { ride } = d; // { e, off, vehicle, start }
  if (ride.vehicle) await P.readRuns([ride.vehicle], 9_000).catch(() => {});
  const pat = net.pats[net.ePat[ride.e]];
  const end = pat.off + pat.len - 1;
  const run = P.runs.get(ride.vehicle);
  const fresh = run && Date.now() - run.at < 70_000 && run.list.length;

  // Next stop by TfL's tracking of this bus.
  let next = -1, eta = null;
  if (fresh) {
    for (const p of run.list) {
      const s = net.index.get(p.stop);
      let hit = -1;
      for (let j = Math.max(ride.e, (ride.at ?? ride.e) - 1); j <= end; j++) if (net.pStop[j] === s) { hit = j; break; }
      if (hit < 0) continue;
      if (next < 0) next = hit;
      if (hit === ride.off) { eta = p.due; break; }
    }
  }
  // Next stop by the phone's own position, which wins when it is sharp.
  if (d.gps && d.gps.acc < 90) {
    const g = nearestOnRoute(ride.at ?? ride.e, end, d.gps);
    if (g && g.off < 160) next = next < 0 || d.gps.acc < 45 ? g.next : Math.max(next, g.next);
  }
  if (next < 0) next = byClock(ride, end);
  next = Math.max(next, ride.at ?? ride.e);
  if (eta === null) eta = Date.now() + Math.max(0, net.base[ride.off] - net.base[Math.max(ride.e, next - 1)]) * 1000 * E.paceAt(Date.now()) * P.traffic;

  const out = { next, eta, toGo: Math.max(0, ride.off - next + 1), tracked: !!fresh };
  out.metres = d.gps ? E.metres(d.gps.lat, d.gps.lon, net.lat[net.pStop[ride.off]], net.lon[net.pStop[ride.off]]) : null;

  // Would another stop now be better? Traffic can eat into the free hour.
  if (d.to && ride.off > next + 1) {
    const to = { ...d.to };
    const w = walkCache.get(`${to.lat.toFixed(4)},${to.lon.toFixed(4)}`);
    if (w) to.streets = w;
    const req = request({ ...d, from: { lat: 0, lon: 0 }, at: Date.now() }, to);
    const left = d.hourEnd ? (d.hourEnd - Date.now()) / 1000 : -1;
    for (let layer = 1; layer <= 2; layer++) {
      const sol = P.solution(req.to, req.at, req.maxWalk, layer);
      const here = Math.max(ride.e, next - 1);
      const secs = P.rideOf(here, Date.now(), ride.vehicle);
      const pick = P.ride(sol, here, Date.now(), left, secs);
      if (pick.off < 0) continue;
      const keep = secs.at(ride.off) + sol.A[net.pStop[ride.off] * E.SLICES + E.slice(left - secs.at(ride.off))];
      if (pick.off !== ride.off && keep - pick.secs > 240) out.better = { off: pick.off, stop: P.stopInfo(net.pStop[pick.off]), saves: keep - pick.secs, keepsFree: layer === 1 && keep === Infinity };
      break;
    }
  }
  return out;
}

function nearestOnRoute(from, end, g) {
  const { net } = planner;
  let best = Infinity, next = from;
  const k = Math.cos((g.lat * Math.PI) / 180) * 111320;
  for (let j = Math.max(planner.net.pats[net.ePat[from]].off, from - 1); j < Math.min(end, from + 14); j++) {
    const a = net.pStop[j], b = net.pStop[j + 1];
    const ax = (net.lon[a] - g.lon) * k, ay = (net.lat[a] - g.lat) * 111320;
    const bx = (net.lon[b] - g.lon) * k, by = (net.lat[b] - g.lat) * 111320;
    const vx = bx - ax, vy = by - ay, L = vx * vx + vy * vy;
    const t = L ? Math.min(1, Math.max(0, -(ax * vx + ay * vy) / L)) : 0;
    const d = Math.hypot(ax + t * vx, ay + t * vy);
    if (d < best - 8) { best = d; next = t > 0.93 && Math.hypot(bx, by) < 45 ? j + 2 : j + 1; }
  }
  return best < Infinity ? { next: Math.min(next, end), off: best } : null;
}

function byClock(ride, end) {
  const { net } = planner;
  const gone = (Date.now() - ride.start) / 1000 / (E.paceAt(Date.now()) * planner.traffic);
  let j = ride.e;
  while (j < end && net.base[j] - net.base[ride.e] < gone) j++;
  return j;
}
