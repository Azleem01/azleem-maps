// Turns the engine's answers and TfL's live feed into advice: which buses are
// worth getting on, where to stand, where to get off, and what it will cost.

import * as E from './engine.js';
import * as T from './tfl.js';

export const FARE = { single: 185, cap: 555 };
const { HOUR, SLICES, SAFE, START, slice } = E;
const GRACE = 15; // seconds between reaching a stop and its bus
const MOST = 5; // hours of taps to consider. From the third on, the daily cap makes them free.
const now = () => Date.now();

export class Planner {
  constructor(net, shapes) {
    this.net = net;
    this.shapes = shapes;
    this.cache = new Map(); // solved destinations
    this.walks = new Map(); // street walking times, "from>to"
    this.boards = new Map(); // live arrivals by stop number
    this.runs = new Map(); // live progress by vehicle
    this.traffic = 1;
    this.closures = []; // stops TfL has closed, and from when to when
  }

  setClosures(list) {
    const mine = list.map((c) => ({ ...c, s: this.net.index.get(c.stop) })).filter((c) => c.s !== undefined);
    if (JSON.stringify(mine) === JSON.stringify(this.closures)) return;
    this.closures = mine;
    this.cache.clear();
  }
  closedAt(ms) { return this.closures.filter((c) => c.from < ms + 1800_000 && c.to > ms); }

  // Closed stops near the start that these buses would normally call at.
  closedNear(req, groups) {
    const lines = new Set(groups.flatMap((g) => g.rows.map((r) => this.net.pats[this.net.ePat[r.e]].line)));
    const out = new Map();
    for (const c of this.closedAt(req.at)) {
      if (E.metres(req.from.lat, req.from.lon, this.net.lat[c.s], this.net.lon[c.s]) > 350) continue;
      if ([...this.linesAt(c.s)].some((l) => lines.has(l))) out.set(c.s, { ...this.stopInfo(c.s), until: Math.max(c.to, out.get(c.s)?.until || 0) });
    }
    return [...out.values()].slice(0, 2);
  }

  // ---- solving a destination -----------------------------------------------

  egress(to, maxWalk, streets) {
    const { net } = this;
    const out = new Float32Array(net.N).fill(Infinity);
    for (const [s] of E.stopsNear(net, to.lat, to.lon, reach(maxWalk))) {
      const w = streets?.get(s) ?? E.walkSecs(net, to.lat, to.lon, net.lat[s], net.lon[s]);
      if (w <= maxWalk) out[s] = w;
    }
    return out;
  }

  solution(to, at, maxWalk, layer = 1) {
    const slot = Math.round(at / 600_000);
    const key = `${to.lat.toFixed(4)},${to.lon.toFixed(4)},${slot},${maxWalk},${this.traffic.toFixed(2)},${to.streets ? 1 : 0}`;
    let sol = this.cache.get(key);
    if (sol) { this.cache.delete(key); this.cache.set(key, sol); } // most recent last
    else {
      const env = E.conditions(this.net, at, this.traffic);
      env.shut = new Uint8Array(this.net.N);
      for (const c of this.closedAt(at)) env.shut[c.s] = 1;
      sol = { env, layers: [E.solve(this.net, env, this.egress(to, maxWalk, to.streets))] };
      this.cache.set(key, sol);
    }
    // Layer 2 allows one more fare, layer 3 two more, and so on.
    while (sol.layers.length < layer) {
      const egress = sol.layers[0].egress;
      const later = E.conditions(this.net, at + 50 * 60_000, this.traffic);
      later.shut = sol.env.shut;
      const prev = sol.layers.length === 1 ? E.solve(this.net, later, egress) : sol.layers[sol.layers.length - 1];
      const next = E.solve(this.net, sol.env, egress, E.restarts(this.net, prev));
      next.prev = prev;
      sol.layers.push(next);
    }
    // Each layer takes about 13 MB. Forget the oldest before the phone minds.
    let held = 0;
    for (const x of this.cache.values()) held += x.layers.length;
    for (const [k, x] of this.cache) { if (held <= 10 || k === key) break; this.cache.delete(k); held -= x.layers.length; }
    return sol.layers[layer - 1];
  }

  // ---- first look: timetable only, answers at once -------------------------

  // Every useful boarding within walking distance, best first. `left` is what
  // remains of a Hopper hour already running (seconds from now), or null.
  options(req, from_ = 1) {
    const { net } = this;
    const { from, to, at, maxWalk } = req;
    const near = E.stopsNear(net, from.lat, from.lon, reach(maxWalk));
    const list = [], late = [];
    for (let layer = from_; layer <= MOST; layer++) {
      const sol = this.solution(to, at, maxWalk, layer);
      for (const [s] of near) {
        const walk = this.walkTo(from, s);
        if (walk > maxWalk || sol.env.shut[s]) continue;
        for (let i = net.sOff[s]; i < net.sOff[s + 1]; i++) {
          const e = net.sEnt[i];
          const f = sol.env.freq[0][e];
          if (!f) continue;
          const wait = 1800 / f;
          const paid = this.pays(req, walk + wait);
          const v = E.onBoard(net, sol, e, paid.left).secs;
          if (paid.free && layer === 1) late.push({ e, s, walk, wait });
          if (v === Infinity) continue;
          list.push({ e, s, walk, wait, layer, fare: req.capped ? 0 : Math.min(FARE.cap, paid.fare + (layer - 1) * FARE.single), total: walk + wait + v });
        }
      }
      if (list.length) break;
    }
    // Free buses left on a running hour: worth comparing with a fresh fare.
    if (req.left > 0 && !req.capped) {
      const sol = this.solution(to, at, maxWalk, 1);
      for (const o of late) {
        const v = E.onBoard(net, sol, o.e, HOUR - SAFE).secs;
        if (v < Infinity) list.push({ ...o, layer: 1, fare: FARE.single, total: o.walk + o.wait + v, fresh: true });
      }
    }
    return list.sort((a, b) => a.fare - b.fare || a.total - b.total);
  }

  // The cheapest plan that holds together when walked through stop by stop: one
  // fare if possible, then two, then the daily cap.
  first(req) {
    for (let layer = 1; layer <= MOST; layer++) {
      const options = this.options(req, layer);
      if (!options.length) return null;
      layer = options[0].layer;
      const plan = this.expected(req, options);
      if (plan) return { options, plan, layer };
    }
    return null;
  }

  // What boarding `t` seconds from now costs, and the free time it leaves.
  pays(req, t, fresh = false) {
    if (req.capped) return { fare: 0, left: HOUR };
    if (!fresh && req.left != null && req.left - t >= 20) return { fare: 0, left: Math.max(0, req.left - t - SAFE), free: true };
    return { fare: FARE.single, left: HOUR - SAFE };
  }

  walkTo(from, s) {
    return from.streets?.get(s) ?? E.walkSecs(this.net, from.lat, from.lon, this.net.lat[s], this.net.lon[s]);
  }

  // Up to five stops whose live boards are worth reading.
  watch(options, limit = 5) {
    const best = options[0];
    if (!best) return [];
    const stops = [], seen = new Set();
    const paid = options.find((o) => o.fresh);
    if (!best.fare && paid) {
      const free = this.watch(options.filter((o) => !o.fare).map((o) => ({ ...o })), 3);
      const more = this.watch(options.filter((o) => o.fresh).map((o) => ({ ...o, fresh: false })), 3);
      return [...new Set([...free, ...more])];
    }
    // The nearer of two stops wins unless walking on clearly helps.
    const order = options.map((o) => [o, o.total + o.walk * 0.45]).sort((a, b) => a[1] - b[1]);
    for (const [o] of order) {
      if (o.fare > best.fare || o.total > best.total + 1500) continue;
      const line = this.net.pats[this.net.ePat[o.e]].line;
      if (seen.has(line) && !stops.includes(o.s)) continue;
      seen.add(line);
      if (!stops.includes(o.s)) { if (stops.length >= limit) continue; stops.push(o.s); }
    }
    return stops;
  }

  // ---- live data -----------------------------------------------------------

  async readBoards(stops, maxAge = 14_000) {
    await Promise.all(stops.map(async (s) => {
      const have = this.boards.get(s);
      if (have && now() - have.at < maxAge) return;
      try {
        const list = await T.arrivalsAt(this.net.ids[s]);
        const letter = list.find((b) => b.letter)?.letter;
        if (letter && !this.net.letters[s]) this.net.letters[s] = letter;
        this.boards.set(s, { at: now(), list });
      } catch (err) {
        if (!have) this.boards.set(s, { at: now(), list: null, err: err.message });
      }
    }));
  }

  async readRuns(vehicles, maxAge = 14_000) {
    const want = vehicles.filter((v) => { const r = this.runs.get(v); return !r || now() - r.at > maxAge; });
    if (!want.length) return;
    const got = await T.follow(want);
    for (const v of want) this.runs.set(v, { at: now(), list: got.get(v) || [] });
    this.learnTraffic();
  }

  // Compare predicted run times with the timetable to see how slow roads are.
  learnTraffic() {
    const ratios = [];
    for (const { list, at } of this.runs.values()) {
      if (now() - at > 120_000 || list.length < 6) continue;
      const m = this.match(list[0].line, list[0].dir, list[0].stop, list[list.length - 1].stop);
      if (!m) continue;
      const plan = (this.net.base[m.b] - this.net.base[m.a]) * E.paceAt(now());
      const real = (list[list.length - 1].due - list[0].due) / 1000;
      if (plan > 240 && real > 120) ratios.push(real / plan);
    }
    if (ratios.length < 3) return;
    ratios.sort((a, b) => a - b);
    const mid = ratios[ratios.length >> 1];
    // Move in steps so the plan does not flicker with every reading.
    const step = Math.round(Math.min(1.45, Math.max(0.8, mid)) * 10) / 10;
    if (Math.abs(step - this.traffic) >= 0.1) this.traffic = step;
  }

  // Route positions of two stops on the same run of a line.
  match(line, dir, a, b) {
    const { net } = this;
    const ia = net.index.get(a), ib = net.index.get(b);
    if (ia === undefined || ib === undefined) return null;
    for (const p of net.byLine.get(line) || []) {
      const P = net.pats[p];
      if (dir >= 0 && P.dir !== dir) continue;
      let ea = -1;
      for (let e = P.off; e < P.off + P.len; e++) {
        if (ea < 0 && net.pStop[e] === ia) ea = e;
        else if (ea >= 0 && net.pStop[e] === ib) return { a: ea, b: e };
      }
    }
    return null;
  }

  position(line, dir, stop) {
    const { net } = this;
    for (const pass of dir >= 0 ? [dir, -1] : [-1]) {
      for (const p of net.byLine.get(line) || []) {
        const P = net.pats[p];
        if (pass >= 0 && P.dir !== pass) continue;
        for (let e = P.off; e < P.off + P.len - 1; e++) if (net.pStop[e] === stop) return e;
      }
    }
    return -1;
  }

  // Seconds from boarding a particular bus to each later stop, using TfL's
  // predictions while they last and the timetable after that.
  rideOf(e, due, vehicle, usual = null) {
    const { net } = this;
    const P = net.pats[net.ePat[e]];
    const end = P.off + P.len - 1;
    const pace = net.lines[P.line].night ? this.traffic : E.paceAt(due + 600_000) * this.traffic;
    const plan = usual || { at: (j) => net.base[j] * pace };
    const run = this.runs.get(vehicle);
    const known = new Map();
    let last = end;
    if (run && run.list.length) {
      let at = e;
      for (const p of run.list) {
        const s = net.index.get(p.stop);
        if (p.due < due - 30_000 || s === undefined) continue;
        for (let j = at; j <= end; j++) if (net.pStop[j] === s) { known.set(j, (p.due - due) / 1000); at = j; break; }
      }
      // Predictions run about 30 minutes ahead. If they stop well short of that
      // before the end of the route, the bus is turning short.
      const final = run.list[run.list.length - 1];
      if (at > e && at < end && final.due < run.at + 25 * 60_000) last = at;
    }
    let anchorE = e, anchorT = 0;
    const secs = new Float32Array(end - e + 1);
    for (let j = e; j <= end; j++) {
      if (known.has(j)) { anchorE = j; anchorT = Math.max(known.get(j), secs[Math.max(0, j - e - 1)]); secs[j - e] = anchorT; } 
      else secs[j - e] = anchorT + plan.at(j) - plan.at(anchorE);
    }
    return { at: (j) => secs[j - e], last, live: known.size > 0 };
  }

  // The best way on from boarding a bus: where to get off and what follows.
  ride(sol, e, due, left, ride) {
    const { net } = this;
    let best = Infinity, off = -1;
    for (let j = e + 1; j <= ride.last; j++) {
      const r = ride.at(j);
      if (r >= best) break;
      const v = r + sol.A[net.pStop[j] * SLICES + slice(left - r)];
      if (v < best - 1) { best = v; off = j; }
    }
    return { secs: best, off };
  }

  // Full journey from a boarding. Uses live boards at change stops when they
  // reach far enough ahead, and expected waits when they do not.
  journey(sol, req, first) {
    const { net } = this;
    const legs = [];
    let { e, due, vehicle, left } = first;
    let fare = first.fare, live = !!first.live, t = due, any = first.any || null;
    let hourEnd = first.free ? req.at + req.left * 1000 : due + HOUR * 1000;
    let spare = Infinity;
    for (let depth = 0; depth < 7; depth++) {
      if (E.londonClock(t).date === 1225) return null; // no buses on Christmas Day
      const usual = { at: (j) => sol.env.ride[j] };
      const run = this.rideOf(e, t, vehicle, usual);
      const { secs, off } = this.ride(sol, e, t, left, run);
      if (secs === Infinity || off < 0) return null;
      const r = run.at(off);
      const P = net.pats[net.ePat[e]];
      legs.push({ kind: 'bus', e, off, line: P.line, vehicle, live, start: t, end: t + r * 1000, any, hourEnd, stops: off - e });
      t += r * 1000; left -= r;
      const s = net.pStop[off];
      const next = E.afterAlight(net, sol, s, left);
      if (next.secs === Infinity) return null;
      if (next.door) {
        legs.push({ kind: 'walk', from: s, to: null, start: t, end: t + next.walk * 1000 });
        return { legs, arrive: t + next.walk * 1000, fare, spare, hourEnd, sure: this.settle(legs, req, first) };
      }
      let at = next.stop;
      if (next.pay) {
        // A second fare: walk to the stop where a new hour serves best.
        const again = this.again(sol, s);
        if (!again) return null;
        if (!req.capped) fare = Math.min(FARE.cap, fare + FARE.single);
        at = again.stop; sol = sol.prev; left = HOUR - SAFE; hourEnd = null;
        if (again.walk) legs.push({ kind: 'walk', from: s, to: at, start: t, end: t + again.walk * 1000 });
        t += again.walk * 1000;
      } else {
        if (next.walk) legs.push({ kind: 'walk', from: s, to: at, start: t, end: t + next.walk * 1000 });
        t += next.walk * 1000; left -= next.walk;
      }
      const pick = this.catchNext(sol, at, t, left);
      if (!pick) return null;
      if (hourEnd === null) hourEnd = pick.due + HOUR * 1000;
      else spare = Math.min(spare, (hourEnd - pick.due) / 1000);
      legs.push({ kind: 'wait', at, start: t, end: pick.due, live: pick.live, pay: hourEnd - pick.due === HOUR * 1000 });
      left -= (pick.due - t) / 1000;
      e = pick.e; t = pick.due; vehicle = pick.vehicle; live = pick.live; any = pick.any;
    }
    return null;
  }

  // What TfL will charge, tap by tap. A new hour only starts with the first tap
  // after the last one ran out, however carefully the plan was budgeted.
  settle(legs, req, first) {
    let end = first.free ? req.at + req.left * 1000 : 0, paid = 0;
    for (const l of legs) {
      if (l.kind !== 'bus') continue;
      const capped = req.capped || paid * FARE.single >= FARE.cap;
      l.pays = !capped && l.start >= end;
      if (l.pays) { paid++; end = l.start + HOUR * 1000; }
      l.hourEnd = capped ? Infinity : end;
    }
    return paid * FARE.single;
  }

  // The usual wait for any of these buses at a given moment, which late in the
  // evening can mean the first night bus.
  waitFor(sol, set, t) {
    for (let later = 0; later < 3 * HOUR; later += 600) {
      let sum = 0, top = 0;
      for (const c of set) { const f = E.often(this.net, sol.env, c.e, t + later * 1000) / 3600; sum += f; top = Math.max(top, f); }
      if (sum > 0) return later + 1 / (sum + top);
    }
    return Infinity;
  }

  again(sol, s) {
    const K = this.net.links;
    let best = Infinity, out = null;
    for (let k = K.off[s]; k < K.off[s + 1]; k++) {
      const v = K.secs[k] + sol.prev.W[K.to[k] * SLICES + START];
      if (v < best) { best = v; out = { stop: K.to[k], walk: K.secs[k] }; }
    }
    return out;
  }

  // The next useful bus at a change stop from time t. The live board settles it
  // for as far ahead as it reaches (about half an hour); after that, expect the
  // usual gap between buses.
  catchNext(sol, s, t, left) {
    const { net } = this;
    const expect = E.worthTaking(net, sol, s, left);
    if (!expect.set.length) return null;
    const any = [...new Set(expect.set.map((c) => net.pats[net.ePat[c.e]].line))];
    const board = this.boards.get(s);
    if (!board?.list || now() - board.at > 90_000) {
      const wait = this.waitFor(sol, expect.set, t) + 20;
      return wait > left ? null : { e: expect.set[0].e, due: t + wait * 1000, vehicle: null, live: false, any };
    }
    let best = null, value = Infinity;
    const shown = new Set();
    for (const b of board.list) {
      const wait = (b.due - t) / 1000;
      const e = this.position(b.line, b.dir, s);
      if (e < 0 || wait < GRACE) continue;
      shown.add(e);
      if (left - wait < 0) continue;
      const v = wait + this.ride(sol, e, b.due, left - wait, this.rideOf(e, b.due, b.vehicle, { at: (j) => sol.env.ride[j] })).secs;
      if (v < value) { value = v; best = { e, due: b.due, vehicle: b.vehicle, live: true, any }; }
    }
    const sight = board.at + 28 * 60_000;
    for (const c of expect.set) {
      if (shown.has(c.e)) continue;
      const wait = Math.max(0, sight - t) / 1000 + 0.5 / c.f;
      if (left - wait < 0) continue;
      const v = wait + E.onBoard(net, sol, c.e, left - wait).secs;
      if (v < value) { value = v; best = { e: c.e, due: t + wait * 1000, vehicle: null, live: false, any }; }
    }
    return best;
  }

  // ---- the advice ----------------------------------------------------------

  // Judge every live bus heading for the watched stops.
  judge(req, stops) {
    const { net } = this;
    const seen = new Map();
    for (const s of stops) {
      const board = this.boards.get(s);
      if (!board?.list) continue;
      const walk = this.walkTo(req.from, s);
      for (const b of board.list) {
        const wait = (b.due - now()) / 1000;
        if (wait < -20 || walk * 0.92 > wait + GRACE || wait > 2400) continue;
        const e = this.position(b.line, b.dir, s);
        if (e < 0) continue;
        const key = b.vehicle + b.line;
        let k = seen.get(key);
        if (!k) seen.set(key, (k = { key, line: b.line, vehicle: b.vehicle, dest: b.dest, at: [] }));
        k.at.push({ s, e, due: b.due, walk });
      }
    }
    const out = [];
    for (const k of seen.values()) {
      const alts = [];
      for (const c of k.at) {
        let best = null;
        for (let layer = 1; layer <= (req.layers || 1); layer++) {
          const sol = this.solution(req.to, req.at, req.maxWalk, layer);
          for (const fresh of req.left > 0 && !req.capped ? [false, true] : [false]) {
            const p = this.pays(req, (c.due - req.at) / 1000, fresh);
            const j = this.journey(sol, req, { e: c.e, due: c.due, vehicle: k.vehicle, live: true, ...p });
            if (!j) continue;
            // A change has to save three minutes to be worth making, and a
            // free tap with little time to spare might cost a second fare.
            const rides = j.legs.filter((l) => l.kind === 'bus').length;
            const risk = req.capped ? 0 : Math.max(0, 480 - j.spare) * 0.7;
            const a = { ...c, ...j, rides, eff: j.arrive + ((rides - 1) * 180 + risk) * 1000, free: p.free };
            if (!best || less([a.fare, a.eff], [best.fare, best.eff])) best = a;
          }
        }
        if (best) alts.push(best);
      }
      if (alts.length) out.push({ key: k.key, line: k.line, vehicle: k.vehicle, dest: k.dest, alts });
    }
    return out;
  }

  // Where to stand, and a verdict for each bus that reaches each stop. The first
  // group is the stop to go to; the rest are nearby alternatives.
  advise(req, vehicles) {
    const alts = vehicles.flatMap((v) => v.alts);
    if (!alts.length) return null;
    const fare = Math.min(...alts.map((a) => a.fare));
    // Never drop the cheapest way through just because it looks roundabout.
    const fussy = alts.some((a) => a.fare === fare && !this.pointless(a));
    const by = new Map();
    for (const v of vehicles) for (const a of v.alts) {
      if (a.fare !== fare || (fussy && this.pointless(a))) continue;
      if (!by.has(a.s)) by.set(a.s, { s: a.s, walk: a.walk, fare, rows: [] });
      by.get(a.s).rows.push({ key: v.key, line: v.line, vehicle: v.vehicle, dest: v.dest, ...a });
    }
    if (!by.size) return null;
    const all = [...by.values()];
    const quickest = Math.min(...all.flatMap((g) => g.rows.map((r) => r.eff)));
    for (const g of all) {
      // Score each stop as if one bus in six never turns up. A stop with several
      // useful buses then beats one that hangs on a single good bus.
      const inOrder = [...g.rows].sort((x, y) => x.eff - y.eff).slice(0, 6);
      let p = 1, sum = 0;
      for (const r of inOrder) { sum += p * (5 / 6) * (r.eff - quickest); p /= 6; }
      sum += p * (inOrder[inOrder.length - 1].eff - quickest + 15 * 60_000);
      g.score = sum / 1000 + g.walk * 0.45;
      this.verdicts(g);
    }
    all.sort((x, y) => x.score - y.score);
    const groups = [];
    for (const g of all) {
      const lines = new Set(g.rows.map((r) => r.line));
      const covered = groups.some((k) => [...lines].every((l) => k.lines.has(l)));
      if (covered || g.score > all[0].score + 720 || !worthTheWalk(groups[0], g)) continue;
      groups.push({ ...g, lines });
      if (groups.length === 3) break;
    }
    // On a running hour, say what a fresh fare would buy.
    let faster = null;
    if (!fare && req.left > 0) {
      const paid = alts.filter((a) => a.fare === FARE.single).sort((x, y) => x.eff - y.eff)[0];
      const free = Math.min(...groups[0].rows.map((r) => r.arrive));
      if (paid && free - paid.arrive > 8 * 60_000) faster = { fare: paid.fare, arrive: paid.arrive, saves: (free - paid.arrive) / 1000 };
    }
    return { fare, groups, faster };
  }

  // A bus in hand beats a slightly quicker one later, more so the longer the
  // wait for it. Otherwise it is better to let this one go.
  verdicts(g) {
    const rows = g.rows.sort((x, y) => x.due - y.due);
    for (let i = 0; i < rows.length; i++) {
      let later = null;
      for (let j = i + 1; j < rows.length; j++) if (!later || rows[j].eff < later.eff) later = rows[j];
      const behind = later ? (rows[i].eff - later.eff) / 1000 : 0;
      const patience = later ? Math.min(420, 120 + (later.due - rows[i].due) / 4000) : 0;
      rows[i].take = !later || behind <= patience;
      rows[i].instead = rows[i].take ? null : {
        line: later.line, due: later.due, sooner: Math.round((rows[i].arrive - later.arrive) / 1000), tight: rows[i].spare < 360 && later.spare > rows[i].spare + 120,
      };
    }
    const best = rows.filter((r) => r.take).sort((x, y) => x.eff - y.eff)[0];
    const count = {};
    g.rows = rows.filter((r) => {
      count[r.line] = (count[r.line] || 0) + 1;
      if (count[r.line] > 2) return false;
      return r.take ? r.eff < best.eff + 30 * 60_000 : r.due < best.due && r.eff < best.eff + 25 * 60_000;
    }).slice(0, 8);
    g.best = best.key;
  }

  // Riding a few stops only to wait for a bus that also calls near here gains
  // nothing.
  pointless(row) {
    const rides = row.legs.filter((l) => l.kind === 'bus');
    return rides.length > 1 && this.linesNear(row.s).has(rides[1].line);
  }

  linesNear(s) {
    this.nearby ||= new Map();
    if (!this.nearby.has(s)) {
      const out = new Set();
      for (const [j] of E.stopsNear(this.net, this.net.lat[s], this.net.lon[s], 420)) for (const l of this.linesAt(j)) out.add(l);
      this.nearby.set(s, out);
    }
    return this.nearby.get(s);
  }

  linesAt(s) {
    const { net } = this;
    const out = new Set();
    for (let i = net.sOff[s]; i < net.sOff[s + 1]; i++) out.add(net.pats[net.ePat[net.sEnt[i]]].line);
    return out;
  }

  // Lines running from this stop now that would not help, so they can be ignored.
  others(req, s, shown) {
    const { net } = this;
    const sol = this.solution(req.to, req.at, req.maxWalk, req.layers || 1);
    const out = new Map();
    let best = Infinity;
    const here = this.linesAt(s);
    for (let i = net.sOff[s]; i < net.sOff[s + 1]; i++) {
      const e = net.sEnt[i], line = net.pats[net.ePat[e]].line;
      if (!sol.env.freq[0][e]) continue;
      const v = E.onBoard(net, sol, e, HOUR - SAFE);
      let secs = v.secs;
      if (v.off >= 0) {
        const plan = E.follow(net, sol, e, 0, HOUR - SAFE);
        const rides = plan ? plan.legs.filter((l) => l.kind === 'bus') : [];
        if (rides.length > 1 && here.has(net.pats[net.ePat[rides[1].from]].line)) secs = Infinity;
      }
      best = Math.min(best, secs);
      out.set(line, Math.min(out.get(line) ?? Infinity, secs));
    }
    return [...out].filter(([l, v]) => v > best + 900 && !shown.has(net.lines[l].id)).map(([l]) => this.lineInfo(l));
  }

  // The same advice from the timetable alone, for later trips or no signal.
  expected(req, options) {
    const { net } = this;
    const best = options.find((o) => !o.fresh) || options[0];
    if (!best) return null;
    const by = new Map();
    for (const o of options) {
      if (o.fare !== best.fare || o.total > best.total + 1200) continue;
      if (!by.has(o.s)) by.set(o.s, { s: o.s, walk: o.walk, fare: o.fare, rows: [], seen: new Set() });
      const g = by.get(o.s);
      const line = net.pats[net.ePat[o.e]].line;
      if (g.seen.has(line) || g.rows.length >= 7) continue;
      g.seen.add(line);
      const sol = this.solution(req.to, req.at, req.maxWalk, o.layer);
      const p = this.pays(req, o.walk + o.wait, o.fresh);
      const j = this.journey(sol, req, { e: o.e, due: req.at + (o.walk + o.wait) * 1000, vehicle: null, live: false, ...p });
      if (!j) continue;
      const rides = j.legs.filter((l) => l.kind === 'bus').length;
      const row = {
        key: `${o.s}x${line}`, line: net.lines[line].id, vehicle: null, s: o.s, e: o.e, walk: o.walk, due: null, take: true, free: p.free,
        every: Math.max(1, Math.round(60 / sol.env.freq[0][o.e])), ...j, rides, eff: j.arrive + (rides - 1) * 180_000,
      };
      if (!this.pointless(row)) g.rows.push(row);
    }
    const all = [...by.values()].filter((g) => g.rows.length);
    if (!all.length) return null;
    for (const g of all) {
      g.rows.sort((x, y) => x.eff - y.eff);
      g.best = g.rows[0].key;
      const good = g.rows.filter((r) => r.eff < g.rows[0].eff + 600_000).length;
      g.score = g.rows[0].eff / 1000 - Math.min(5, good) * 60 + g.walk * 0.45;
    }
    all.sort((x, y) => x.score - y.score);
    const groups = [];
    for (const g of all) {
      const lines = new Set(g.rows.map((r) => r.line));
      if (groups.some((k) => [...lines].every((l) => k.lines.has(l))) || g.score > all[0].score + 720 || !worthTheWalk(groups[0], g)) continue;
      groups.push({ ...g, lines });
      if (groups.length === 3) break;
    }
    return { fare: groups[0].fare, groups, faster: null };
  }

  // ---- describing things for the screen --------------------------------------

  lineInfo(l) { const x = this.net.lines[l]; return { id: x.id, name: x.name, night: x.night }; }

  stopInfo(s) {
    const { net } = this;
    return { n: s, id: net.ids[s], name: net.name(s), letter: net.letters[s], lat: net.lat[s], lon: net.lon[s] };
  }

  describe(row) {
    const { net } = this;
    const legs = row.legs.map((l) => {
      if (l.kind === 'walk') return { kind: 'walk', from: this.stopInfo(l.from), to: l.to === null ? null : this.stopInfo(l.to), start: l.start, end: l.end };
      if (l.kind === 'wait') return { kind: 'wait', at: this.stopInfo(l.at), start: l.start, end: l.end, live: l.live };
      return {
        kind: 'bus', line: this.lineInfo(l.line), any: (l.any || []).map((x) => this.lineInfo(x)),
        from: this.stopInfo(net.pStop[l.e]), to: this.stopInfo(net.pStop[l.off]), e: l.e, off: l.off,
        start: l.start, end: l.end, stops: l.stops, live: l.live, vehicle: l.vehicle, hourEnd: l.hourEnd, pays: l.pays,
        towards: net.pats[net.ePat[l.e]].to,
      };
    });
    const line = net.lines[net.pats[net.ePat[row.e]].line];
    return {
      key: row.key, line: { id: line.id, name: line.name, night: line.night }, vehicle: row.vehicle, dest: row.dest,
      stop: this.stopInfo(row.s), walk: row.walk, due: row.due, every: row.every, arrive: row.arrive, fare: row.fare, sure: row.sure,
      free: !!row.free, spare: Number.isFinite(row.spare) ? row.spare : null, hourEnd: row.hourEnd,
      take: row.take, rides: row.rides, instead: row.instead ? { ...row.instead, name: net.lines.find((x) => x.id === row.instead.line)?.name } : null, legs,
    };
  }

  // The road between two positions on a route, as [lon, lat] points.
  road(e, off) {
    const { net } = this;
    const pi = net.ePat[e], P = net.pats[pi];
    const enc = this.shapes?.[net.lines[P.line].id]?.[P.k];
    const stops = [];
    for (let j = e; j <= off; j++) stops.push([net.lon[net.pStop[j]], net.lat[net.pStop[j]]]);
    if (!enc) return { path: stops, stops };
    const line = decodeLine(enc);
    const all = [];
    for (let j = P.off; j < P.off + P.len; j++) all.push([net.lon[net.pStop[j]], net.lat[net.pStop[j]]]);
    const at = project(line, all);
    const a = at[e - P.off], b = at[off - P.off];
    const path = [a.p, ...line.slice(a.i + 1, b.i + 1), b.p];
    return { path: path.length > 1 ? path : stops, stops };
  }
}

// Another stop is only worth mentioning if it is clearly quicker, clearly
// closer, or about as good on both counts with different buses.
function worthTheWalk(main, g) {
  if (!main) return true;
  const best = (x) => Math.min(...x.rows.map((r) => r.eff)) / 1000;
  const gain = best(main) - best(g), extra = g.walk - main.walk;
  return gain > 240 || (extra < -150 && gain > -600) || (extra < 200 && gain > -180);
}

const reach = (maxWalk) => (maxWalk * E.WALK.speed) / E.WALK.detour * 1.12;
const less = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };

export function decodeLine(s) {
  const out = [];
  let i = 0, y = 0, x = 0;
  const next = () => {
    let r = 0, k = 0, b;
    do { b = s.charCodeAt(i++) - 63; r |= (b & 0x1f) << k; k += 5; } while (b >= 0x20);
    return r & 1 ? ~(r >> 1) : r >> 1;
  };
  while (i < s.length) { y += next(); x += next(); out.push([x / 1e5, y / 1e5]); }
  return out;
}

// Where each stop sits along a road, in order, never stepping back.
export function project(line, pts) {
  let from = 0;
  return pts.map((s, n) => {
    let best = Infinity, hit = { i: from, p: line[from] };
    const left = pts.length - n;
    const to = Math.min(line.length - 1, from + Math.ceil(((line.length - from) / left) * 6) + 25);
    for (let i = from; i < to; i++) {
      const [ax, ay] = line[i], [bx, by] = line[i + 1];
      const k = Math.cos((ay * Math.PI) / 180);
      const vx = (bx - ax) * k, vy = by - ay, wx = (s[0] - ax) * k, wy = s[1] - ay;
      const L = vx * vx + vy * vy;
      const t = L ? Math.min(1, Math.max(0, (wx * vx + wy * vy) / L)) : 0;
      const d = Math.hypot(wx - t * vx, wy - t * vy);
      if (d < best - 1e-6) { best = d; hit = { i, p: [ax + (bx - ax) * t, ay + (by - ay) * t] }; }
    }
    from = hit.i;
    return hit;
  });
}
