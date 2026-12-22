// Azleem Maps. State, screens and the loop that keeps them honest.
import { h, icon, plate, clock, date, mins, span, money, stopName, short } from './dom.js';
import { load, save } from './store.js';
import * as Places from './places.js';
import * as Map from './map.js';
import * as Alarm from './alarm.js';
import { metres, londonClock } from './engine.js';

const $ = (id) => document.getElementById(id);
const HOUR = 3600_000;
const FARE = { single: 185, cap: 555 };

const set = Object.assign({ walk: 30, changes: true, key: '' }, load('settings', {}));
const S = {
  view: 'home', gps: null, from: null, to: null, when: { mode: 'now', at: null },
  plan: null, group: 0, pick: null, notices: null, glance: {}, busy: false,
  ride: load('ride', null), taps: load('taps', []), at: 'mid', bus: false,
};

// ---- the engine, off the main thread --------------------------------------------

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let seq = 0;
const calls = new globalThis.Map();
function ask(type, data = {}, onMessage) {
  const id = ++seq;
  return new Promise((ok, no) => {
    calls.set(id, { ok, no, onMessage });
    worker.postMessage({ type, id, ...data });
  });
}
worker.onmessage = ({ data }) => {
  const c = calls.get(data.id);
  if (data.type === 'plan') { if (planning === data.id) gotPlan(data); return; }
  if (data.type === 'error' && planning === data.id) { if (!S.plan) toast(data.busy ? 'TfL is limiting requests. Trying again shortly.' : 'That trip couldn’t be worked out. Trying again.'); again(); return; }
  if (data.type === 'notices' && planning === data.id) { S.notices = data; return draw(); }
  if (data.type === 'extra' && planning === data.id) { S.extra = data.faster; if (S.plan) S.plan.faster = data.faster; return draw(); }
  if (data.type === 'draw') { if (data.token === drawing) paint(data); return; }
  if (data.type === 'shapes') { if (S.plan) drawJourney(); return; }
  if (!c) return;
  if (data.type === 'error') { calls.delete(data.id); c.no(Object.assign(new Error(data.message), { busy: data.busy })); return; }
  calls.delete(data.id); c.ok(data);
};
worker.onerror = () => toast('The route engine stopped. Close the app and open it again.');

// ---- money: taps, the free hour, the daily cap -----------------------------------

const dayOf = (t) => new Date(t - 4.5 * HOUR).toDateString(); // TfL's day turns over at 04:30
const today = () => S.taps.filter((t) => dayOf(t.at) === dayOf(Date.now()));
const spent = () => Math.min(FARE.cap, today().reduce((n, t) => n + t.fare, 0));
const hourEnd = () => { const t = [...S.taps].reverse().find((x) => x.fare > 0); return t && t.at + HOUR > Date.now() ? t.at + HOUR : null; };
const capped = () => spent() >= FARE.cap;

function tapIn() {
  const free = hourEnd() || capped();
  S.taps = [...S.taps.filter((t) => Date.now() - t.at < 8 * 24 * HOUR), { at: Date.now(), fare: free ? 0 : Math.min(FARE.single, FARE.cap - spent()) }];
  save('taps', S.taps);
}
function untap(at) { S.taps = S.taps.filter((t) => t.at !== at); save('taps', S.taps); }

// ---- where you are ---------------------------------------------------------------

let watching = null;
function locate(ask = false) {
  if (Alarm.isNative()) { window.webkit.messageHandlers.azleem.postMessage({ type: 'locate' }); return; }
  if (!navigator.geolocation) return;
  if (watching !== null) { if (!ask || S.gps) return; navigator.geolocation.clearWatch(watching); }
  watching = navigator.geolocation.watchPosition(
    (p) => located({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, head: p.coords.speed > 1.2 ? p.coords.heading : null, at: Date.now() }),
    (e) => { S.gpsError = e.code === 1 ? 'off' : 'lost'; if (e.code === 1) { watching = null; } draw(); },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
  );
}
function located(g) {
  const first = !S.gps;
  const jumped = S.gps && metres(S.gps.lat, S.gps.lon, g.lat, g.lon);
  S.gps = g; S.gpsError = null;
  save('last', { lat: g.lat, lon: g.lon });
  Map.user(g);
  if (first) {
    if (S.view === 'home') { Map.centre(g, 14.6, padding()); look(); }
    if (S.view === 'route' && !S.from) plan();
    draw();
  }
  if (S.ride) tick();
  else if (S.view === 'route' && !S.from && jumped > 0 && S.planFrom && metres(S.planFrom.lat, S.planFrom.lon, g.lat, g.lon) > 120) plan({ quiet: true });
}
window.azleemLocation = located; // the iPhone app calls this

const origin = () => S.from || S.gps;

// ---- planning ----------------------------------------------------------------------

let planning = 0, timer = null, drawing = 0;

function plan({ quiet = false } = {}) {
  const from = origin();
  clearTimeout(timer);
  if (!S.to || !from) { draw(); return; }
  S.planFrom = { lat: from.lat, lon: from.lon };
  const w = S.when;
  S.busy = !quiet || !S.plan;
  if (!quiet) { S.plan = null; S.notices = null; S.extra = null; S.group = 0; S.pick = null; }
  planning = ++seq;
  worker.postMessage({
    type: 'plan', id: planning, quiet: quiet && S.notices !== null, from: { lat: from.lat, lon: from.lon }, to: { lat: S.to.lat, lon: S.to.lon },
    at: w.mode === 'leave' ? w.at : 0, arriveBy: w.mode === 'arrive' ? w.at : 0,
    hourEnd: hourEnd(), capped: capped(), maxWalk: set.walk * 60,
  });
  draw();
}

function gotPlan(p) {
  const old = S.plan;
  // A slower first look must not wipe live times already on screen.
  if (p.stage === 'timetable' && old && old.stage === 'live') return;
  const stop = old?.groups?.[S.group]?.stop.n;
  if (p.fare === FARE.single && !p.faster && S.extra) p.faster = S.extra;
  S.plan = p; S.busy = !!p.waiting;
  if (p.groups) {
    const g = p.groups.findIndex((x) => x.stop.n === stop);
    S.group = g < 0 ? 0 : g;
    if (S.pick && !p.groups[S.group].buses.some((b) => b.key === S.pick)) S.pick = null;
  }
  if (S.view === 'route') { draw(); drawJourney(); again(); moveBuses(); }
}
const again = () => {
  clearTimeout(timer);
  if (S.when.mode === 'now' && S.view === 'route' && !document.hidden) timer = setTimeout(() => plan({ quiet: true }), S.plan?.stage === 'live' ? 20_000 : 30_000);
};

const group = () => S.plan?.groups?.[S.group];
// The first bus worth taking, unless you tapped another.
const chosen = () => { const g = group(); return g && (g.buses.find((b) => b.key === S.pick) || (S.plan.stage === 'live' && g.buses.find((b) => b.take)) || g.buses.find((b) => b.key === g.best) || g.buses[0]); };

let drawnKey = '';
function drawJourney(fit = false) {
  const b = chosen();
  if (S.view !== 'route' || !S.to) return;
  Map.destination(S.to);
  if (!b || (S.walkIt && S.plan?.onFoot)) {
    drawnKey = '';
    drawing = ++seq; // ignore any bus line still being worked out
    const mine = drawing, f = origin();
    if (!f) return;
    const straight = [[f.lon, f.lat], [S.to.lon, S.to.lat]];
    Map.journey(S.plan?.onFoot ? { legs: [{ kind: 'walk', path: straight }] } : null);
    Map.fit(straight, padding(), 15.5);
    if (S.plan?.onFoot) ask('walk', { a: [f.lat, f.lon], b: [S.to.lat, S.to.lon] }).then((w) => { if (mine === drawing && S.view === 'route') { Map.journey({ legs: [{ kind: 'walk', path: w.path }] }); Map.fit(w.path, padding()); } }).catch(() => {});
    return;
  }
  const key = [group().stop.n, b.legs.map((l) => (l.kind === 'bus' ? `${l.line.id}:${l.e}-${l.off}` : '')).join()].join('|');
  drawing = ++seq;
  S.refit = fit || key !== drawnKey;
  drawnKey = key;
  worker.postMessage({ type: 'draw', id: drawing, token: drawing, row: b, from: origin(), to: S.to });
}
function paint({ legs }) {
  const b = chosen(), g = group();
  if (!b || S.view !== 'route') return;
  const halts = [...S.plan.groups.filter((x) => x !== g).map((x) => ({ ...x.stop, alt: true, tap: () => chooseStop(S.plan.groups.indexOf(x)) })), g.stop];
  for (const l of b.legs) if (l.kind === 'bus') { halts.push({ ...l.to, letter: '' }); if (l !== b.legs[0]) halts.push({ ...l.from, change: true }); }
  Map.journey({ legs, halts });
  if (S.refit) { S.refit = false; Map.fit(legs.flatMap((l) => l.path), padding()); }
}

function moveBuses() {
  const g = S.view === 'route' && S.plan?.stage === 'live' && !(S.walkIt && S.plan.onFoot) && group();
  if (!g) { Map.liveBuses([], {}); return; }
  const rows = g.buses.filter((b) => b.vehicle && b.take);
  ask('where', { rows: rows.map((b) => ({ key: b.key, vehicle: b.vehicle, e: b.legs[0].e })) }).then(({ at }) => { if (S.view === 'route') Map.liveBuses(rows, at); }).catch(() => {});
}
setInterval(() => { if (!document.hidden && S.view === 'route') { moveBuses(); refreshTimes(); } }, 5000);

// Times for the places list, worked out ahead so they are there when you look.
let looking = 0;
function look() {
  const from = S.gps;
  if (!from || S.view !== 'home') return;
  const to = Places.likely(from).slice(0, 6);
  if (!to.length) return;
  const mine = ++looking;
  ask('glance', { from: { lat: from.lat, lon: from.lon }, to: to.map(({ id, lat, lon }) => ({ id, lat, lon })), hourEnd: hourEnd(), capped: capped(), maxWalk: set.walk * 60 })
    .then(({ list: l }) => { if (mine === looking) { S.glance = Object.fromEntries(l.map((x) => [x.id, x])); S.glanceAt = Date.now(); draw(); } }).catch(() => {});
}

// ---- moving between screens ----------------------------------------------------------

function go(view, more = {}) {
  Object.assign(S, more);
  const from = S.view;
  S.view = view;
  if (view !== 'route') { clearTimeout(timer); Map.liveBuses([], {}); }
  if (view === 'home') { S.to = null; S.from = null; S.plan = null; S.when = { mode: 'now', at: null }; S.walkIt = null; drawnKey = ''; Map.journey(null); Map.destination(null); if (S.gps) Map.centre(S.gps, 14.6, padding()); look(); }
  dock(view === 'search' || view === 'settings' ? 'full' : 'mid');
  if (from !== view) $('view').scrollTop = 0;
  draw();
}

function choose(place) {
  if (S.asking === 'from') { S.from = place; S.asking = null; go('route'); plan(); return; }
  if (S.asking === 'save') { Places.add({ ...place, id: undefined, kind: S.saveAs, name: S.saveAs === 'home' ? 'Home' : place.name, note: S.saveAs === 'home' ? [place.name, place.note].filter(Boolean).join(', ') : place.note }); S.asking = null; go('settings'); return; }
  const recent = load('recent', []).filter((r) => metres(r.lat, r.lon, place.lat, place.lon) > 40);
  if (!place.id) save('recent', [{ name: place.name, note: place.note, lat: place.lat, lon: place.lon }, ...recent].slice(0, 6));
  S.walkIt = null;
  go('route', { to: place });
  Map.destination(place);
  if (!origin()) locate(true);
  plan();
}
function chooseStop(i) { S.group = i; S.pick = null; draw(); drawJourney(true); moveBuses(); }

function toast(text) {
  const t = $('toast');
  t.textContent = text; t.classList.add('up');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('up'), 4200);
}

// ---- drawing the screens ---------------------------------------------------------------

let held = false, stale = false;
addEventListener('pointerdown', () => { held = true; }, true);
for (const e of ['pointerup', 'pointercancel']) addEventListener(e, () => setTimeout(() => { held = false; if (stale) draw(); }, 60), true);

function draw() {
  if (held) { stale = true; return; }
  stale = false;
  const v = $('view');
  if (S.view === 'search') { if (!v.querySelector('.find')) v.replaceChildren(...searchView()); $('act').replaceChildren(); over(); return; }
  const top = v.scrollTop;
  const [body, act] = { home: homeView, route: routeView, ride: rideView, settings: settingsView }[S.view]();
  v.replaceChildren(...body.filter(Boolean));
  $('act').replaceChildren(...(act || []).filter(Boolean));
  v.scrollTop = top;
  over();
  requestAnimationFrame(measure);
}

function over() {
  const end = hourEnd();
  const bits = [];
  if (S.view !== 'ride' && S.view !== 'search' && S.view !== 'settings') {
    if (capped()) bits.push(h('div', { class: 'hour' }, 'Buses are free today', h('small', {}, 'You reached the £5.55 cap')));
    else if (end) bits.push(h('div', { class: 'hour' }, `Free buses until ${clock(end)}`, h('small', {}, `${mins((end - Date.now()) / 1000)} min left to tap in`)));
  }
  if (S.view === 'home' || S.view === 'route' || S.view === 'ride') {
    bits.push(h('button', { class: `round ${S.view === 'ride' && S.follow ? 'on' : ''}`, 'aria-label': 'Centre the map on me', onclick: () => { S.follow = true; locate(true); if (S.gps) Map.centre(S.gps, 15.5, padding()); else toast('Waiting for your location'); } }, icon('here')));
  }
  $('over').replaceChildren(...bits);
}

// -- home

function homeView() {
  const list = Places.likely(S.gps).slice(0, 6);
  const rows = list.map((p) => {
    const g = S.glance[p.id];
    return h('button', { class: 'row', onclick: () => choose(p) },
      icon(p.kind === 'place' ? 'place' : p.kind), h('div', { class: 't' }, h('b', {}, p.name), p.note && h('span', {}, p.note)),
      g && !g.none && h('div', { class: 'e' }, h('b', {}, span(g.secs)), h('span', {}, g.walk || g.here ? 'on foot' : g.fare ? money(g.fare) : 'free now')));
  });
  const recent = load('recent', []).filter((r) => !list.some((p) => metres(p.lat, p.lon, r.lat, r.lon) < 60)).slice(0, Math.max(0, 5 - rows.length));
  for (const r of recent) rows.push(h('button', { class: 'row', onclick: () => choose(r) }, icon('recent'), h('div', { class: 't' }, h('b', {}, r.name), r.note && h('span', {}, r.note))));
  const paid = spent();
  return [[
    h('button', { class: 'where', onclick: () => go('search', { asking: 'to' }) }, icon('search'), 'Where to?'),
    hint(),
    S.gpsError === 'off' && h('p', { class: 'note' }, `Location is off, so there’s no telling which stops are near you. Turn it on in iPhone Settings under ${Alarm.isNative() ? 'Azleem Maps' : 'Privacy, Location Services, Safari Websites'}, or start from an address.`),
    rows.length ? h('div', {}, rows) : h('div', { class: 'pad', style: 'padding-top:10px;padding-bottom:14px' }, h('p', {}, 'Save home and the places you go most, and their times show up here before you ask.'), h('div', { style: 'display:flex;gap:24px;margin-top:4px' }, h('button', { class: 'link', onclick: () => go('settings') }, 'Add your places'), h('button', { class: 'link', onclick: paste }, 'Paste my places'))),
    h('div', { class: 'foot' }, h('span', { class: 'small soft' }, paid ? `${money(paid)} on buses today. ` : 'Nothing spent on buses today. ', !hourEnd() && !capped() && h('button', { class: 'link', onclick: () => { tapIn(); toast(`Free buses until ${clock(hourEnd())}.`); go('home'); } }, 'I just tapped in')), h('button', { class: 'icon', 'aria-label': 'Settings', style: 'margin-right:-10px', onclick: () => go('settings') }, icon('set'))),
  ], null];
}

// Safari can't do this for you, so say how, once.
function hint() {
  const ios = /iPhone|iPad/.test(navigator.userAgent), alone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (!ios || alone || Alarm.isNative() || load('hinted', false)) return null;
  return h('div', { class: 'note', style: 'display:flex;gap:12px;align-items:flex-start' }, h('span', { style: 'flex:1' }, 'Put this on your Home Screen first: tap Share, then Add to Home Screen. iPhone keeps that copy separate, so add your places there.'), h('button', { class: 'icon', style: 'margin:-10px -12px -10px 0', 'aria-label': 'Dismiss', onclick: () => { save('hinted', true); draw(); } }, icon('close')));
}

// -- search

let hunt = null, huntTimer = null;
function searchView() {
  const box = h('div', {});
  const words = { to: 'Where to?', from: 'Starting from?', save: S.saveAs === 'home' ? 'Your home address' : 'Address to save' }[S.asking];
  const input = h('input', { type: 'search', placeholder: words, 'aria-label': words, autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'search', onkeydown: (e) => { if (e.key === 'Enter') input.blur(); }, oninput: () => { clearTimeout(huntTimer); huntTimer = setTimeout(() => seek(input.value, box), 240); } });
  const back = () => (S.asking === 'save' ? go('settings') : S.asking === 'from' ? go('route') : go('home'));
  setTimeout(() => input.focus(), 50);
  blank(box);
  return [h('div', { class: 'find' }, h('button', { class: 'icon', 'aria-label': 'Back', onclick: back }, icon('back')), input), box];
}
function blank(box) {
  const rows = [];
  if (S.asking === 'from') rows.push(h('button', { class: 'row', onclick: () => { S.from = null; go('route'); plan(); } }, icon('here'), h('div', { class: 't' }, h('b', {}, 'Where I am now'))));
  for (const p of S.asking === 'save' ? [] : Places.likely(S.asking === 'to' ? S.gps : null).slice(0, 8)) rows.push(result(p));
  for (const r of S.asking === 'save' ? [] : load('recent', []).slice(0, 4)) rows.push(result({ ...r, old: true }));
  box.replaceChildren(...rows);
}
const result = (p) => h('button', { class: 'row', onclick: () => choose(p) }, icon(p.old ? 'recent' : p.stop ? 'stop' : p.id && p.kind ? p.kind : 'place'), h('div', { class: 't' }, h('b', {}, p.name), p.note && h('span', {}, p.note)));
async function seek(q, box) {
  hunt?.abort(); hunt = new AbortController();
  const mine = hunt;
  if (q.trim().length < 2) { blank(box); return; }
  const near = origin();
  const [found, stops] = await Promise.all([
    Places.search(q, near, mine.signal).catch((e) => (e.name === 'AbortError' ? null : 'offline')),
    ask('stops', { q, near: near && { lat: near.lat, lon: near.lon } }).then((r) => r.list).catch(() => []),
  ]);
  if (mine.signal.aborted || found === null) return;
  const rows = (found === 'offline' ? [] : found).map(result);
  for (const s of stops.slice(0, 3)) rows.push(result({ name: s.name, note: 'Bus stop', lat: s.lat, lon: s.lon, stop: true }));
  if (!rows.length) rows.push(h('p', { class: 'pad', style: 'padding-top:16px' }, found === 'offline' ? 'No signal, so addresses can’t be looked up. Your saved places and bus stop names still work.' : `Nothing in London matches “${q.trim()}”. Try the postcode.`));
  box.replaceChildren(...rows);
}

// -- route

function routeView() {
  const p = S.plan, g = group();
  const from = S.from ? S.from.name : 'here';
  const [verb, when] = { now: [', leaving ', 'now'], leave: [', leaving at ', clock(S.when.at || 0)], arrive: [', arriving by ', clock(S.when.at || 0)] }[S.when.mode];
  const far = S.when.at && S.when.at - Date.now() > 16 * HOUR ? `, ${date(S.when.at)}` : '';
  const head = h('div', { class: 'trip' }, h('div', { class: 't' }, h('b', {}, S.to.name),
    h('span', { class: 'small soft' }, 'from ', h('button', { class: 'link', onclick: () => go('search', { asking: 'from' }) }, from), verb, h('button', { class: 'link', onclick: () => { S.timing = !S.timing; draw(); } }, when + far))),
  h('button', { class: 'icon', 'aria-label': 'Close', onclick: () => go('home') }, icon('close')));
  const out = [head, S.timing && timing()];
  const act = [];

  if (!origin()) {
    out.push(h('div', { class: 'answer' }, h('h1', {}, 'Where are you?'), h('p', {}, S.gpsError === 'off' ? 'Location is turned off for this app. Turn it on in Settings, or pick a starting point.' : 'Looking for your location.')));
    act.push(h('button', { class: 'big dark', onclick: () => go('search', { asking: 'from' }) }, 'Pick a starting point'));
    return [out, act];
  }
  if (!p) { out.push(h('div', { class: 'answer' }, h('h1', {}, 'Checking every bus'), h('p', { class: 'soft' }, 'Working out which ones get you there on one fare.'))); return [out, act]; }

  const walkFirst = p.onFoot && (!g || p.fare > 0 || p.onFoot < 660) && S.walkIt !== false;
  if (walkFirst) {
    S.walkIt = true;
    out.push(h('div', { class: 'answer' }, h('h1', {}, `There by ${clock((p.leave || p.at) + p.onFoot * 1000)}`, h('span', { class: 'fare' }, 'Free')), h('p', {}, `It’s a ${span(p.onFoot)} walk, so there’s no need to pay for a bus.`)));
    if (g) {
      const b = chosen();
      act.push(h('button', { class: 'big dark', onclick: () => { S.walkIt = false; draw(); drawJourney(true); } }, `Take a bus instead: ${clock(b.arrive)}, ${money(p.fare)}`));
    }
    return [out, act];
  }
  if (p.stage === 'none') { out.push(...nothing(p)); return [out, act]; }

  const b = chosen();
  const live = p.stage === 'live';
  const good = g.buses.filter((x) => x.take);
  const names = [...new Set(good.map((x) => x.line.name))];
  const there = g.walk < 75;
  const onward = new Set(good.map((x) => x.legs.filter((l) => l.kind === 'bus')[1]?.line.name || ''));
  const meets = names.length > 1 && onward.size === 1 && [...onward][0] ? ` They all meet the ${[...onward][0]}.` : '';
  const later = S.when.mode !== 'now';
  out.push(h('div', { class: 'answer' },
    h('h1', {}, S.when.mode === 'arrive' ? `Leave by ${clock(p.leave)}` : `There by ${clock(b.arrive)}`, h('span', { class: 'fare' }, money(b.fare))),
    S.when.mode === 'arrive' && h('p', {}, `That gets you there around ${clock(b.arrive)}, with a few minutes spare.`),
    h('p', {}, there ? (later ? 'Start at ' : 'You’re at ') : `Walk ${mins(g.walk)} min to `, h('b', {}, stopName(g.stop)), there ? '. ' : ', then ', names.length > 1 ? `${there ? 'Get' : 'get'} on any of these.` : `${there ? 'Get' : 'get'} on the ${names[0]}.`, meets),
    b.fare > FARE.single && h('p', { class: 'small soft' }, manyFares(b)),
    p.faster && h('p', { class: 'small soft' }, b.fare ? `${money(p.faster.fare)} would get you there at ${clock(p.faster.arrive)}, ${span(p.faster.saves)} sooner.` : `Paying ${money(p.faster.fare)} for a new hour would get you there at ${clock(p.faster.arrive)}.`)));

  const odd = holidays(p.leave || p.at);
  if (odd) out.push(h('p', { class: 'note' }, odd));
  if (p.stage === 'offline') out.push(h('p', { class: 'note' }, 'No live times are coming through, so these are from the timetable.'));
  if (p.stage === 'quiet') out.push(h('p', { class: 'note' }, 'Nothing useful is due in the next half hour. These are the usual gaps between buses.'));

  out.push(h('div', { class: 'cols' }, h('span', {}, 'Bus'), h('span', {}, live ? 'Due' : 'How often'), h('span', {}, 'There by')));
  for (const x of g.buses) out.push(busRow(x, x === b, live));
  if (g.others.length) out.push(h('div', { class: 'aside' }, h('span', { class: 'small soft' }, 'These won’t help'), h('div', { class: 'plates' }, g.others.slice(0, 10).map((l) => plate(l, 's off')))));

  const more = p.groups.filter((x) => x !== g);
  if (more.length) {
    out.push(h('div', { class: 'stops' }, more.map((x) => h('button', { class: 'row', onclick: () => chooseStop(p.groups.indexOf(x)) },
      h('div', { class: 't' }, h('b', {}, stopName(x.stop)), h('span', {}, `${mins(x.walk)} min walk, there by ${clock(Math.min(...x.buses.map((y) => y.arrive)))}`)),
      h('div', { class: 'plates' }, [...new globalThis.Map(x.buses.filter((y) => y.take).map((y) => [y.line.id, y.line])).values()].slice(0, 3).map((l) => plate(l, 's')))))));
  }
  for (const c of p.closed || []) out.push(h('p', { class: 'note' }, h('b', {}, `${stopName(c)} is closed`), `${c.until - Date.now() < 120 * 24 * HOUR ? ` until ${date(c.until)}` : ''}, so this trip avoids it.`));
  for (const n of (S.notices?.notices || []).slice(0, 3)) out.push(h('p', { class: 'note' }, h('b', {}, `${n.name}: `), n.text.length > 240 ? n.text.slice(0, n.text.lastIndexOf(' ', 240)) + '…' : n.text));
  out.push(strip(b, g));

  if (S.when.mode === 'now') act.push(h('button', { class: 'big tap', onclick: () => board(b) }, `I’m on the ${b.line.name}`));
  return [out, act];
}

// Days when the timetable can't be taken at its word.
function holidays(t) {
  const { date: d, hour, holiday } = londonClock(t);
  if (d === 1224 && hour >= 17) return 'Buses wind down from 18:00 on Christmas Eve and stop before midnight. Trust the live times over these.';
  if (d === 1226) return 'Boxing Day has a reduced service, much like a Sunday. Expect longer gaps between buses.';
  return holiday ? 'It’s a bank holiday, so buses keep Sunday times.' : null;
}

// Why a trip costs more than one fare, or might.
function manyFares(b) {
  if (b.sure < b.fare) return `It could cost just ${money(b.sure)} if the buses line up, but allow for ${money(b.fare)}.`;
  if (b.fare >= FARE.cap) return 'It’s a long way: three fares, which is the daily cap, so any bus after that is free.';
  return `It’s too far for one hour of taps, so this trip needs ${Math.round(b.fare / FARE.single)} fares.`;
}

function busRow(x, sel, live) {
  const rides = x.legs.filter((l) => l.kind === 'bus');
  if (!x.take) {
    const i = x.instead;
    const later = i.due - x.due;
    return h('button', { class: `bus no ${sel ? 'sel' : ''}`, 'data-due': x.due, onclick: () => { S.pick = x.key; draw(); drawJourney(); } }, h('span', {}, plate(x.line, 'off')),
      h('div', { class: 'd' }, h('b', {}, 'Let it go'), h('span', {}, `The ${i.name} ${later < 90_000 ? 'right behind' : `${mins(later / 1000)} min later`} ${i.tight ? 'leaves more time for your free change' : `is ${mins(i.sooner)} min quicker`}`)), h('span', { class: 'a soft' }, clock(x.arrive)));
  }
  return h('button', { class: `bus ${sel ? 'sel' : ''}`, 'aria-pressed': sel, 'data-due': x.due || '', onclick: () => { S.pick = x.key; draw(); drawJourney(); } }, h('span', {}, plate(x.line)),
    h('div', { class: 'd' }, h('b', { class: 'due' }, live ? due(x.due) : `every ${x.every} min`), h('span', {}, `${rides.length > 1 ? 'off at' : 'all the way to'} ${short(rides[0].to.name)}`)), h('span', { class: 'a' }, clock(x.arrive)));
}
const due = (t) => { const s = (t - Date.now()) / 1000; return s < 45 ? 'now' : `${Math.max(1, Math.floor(s / 60 + 0.25))} min`; };
function refreshTimes() {
  for (const el of document.querySelectorAll('.bus[data-due]')) { const d = el.querySelector('.due'); if (d && el.dataset.due) d.textContent = due(+el.dataset.due); }
}

function timing() {
  const mode = S.when.mode;
  const base = S.when.at || Math.ceil((Date.now() + 10 * 60_000) / 300_000) * 300_000;
  const local = new Date(base - new Date(base).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const pick = (m) => { S.when = m === 'now' ? { mode: 'now', at: null } : { mode: m, at: base }; if (m === 'now') S.timing = false; plan(); };
  return h('div', {}, h('div', { class: 'seg' }, ['now', 'leave', 'arrive'].map((m) => h('button', { 'aria-pressed': String(mode === m), onclick: () => pick(m) }, { now: 'Leave now', leave: 'Leave at', arrive: 'Arrive by' }[m]))),
    mode !== 'now' && h('input', { class: 'pick', type: 'datetime-local', value: local, 'aria-label': mode === 'leave' ? 'Leave at' : 'Arrive by', onchange: (e) => { const t = new Date(e.target.value).getTime(); if (t) { S.when.at = t; plan(); } } }));
}

function nothing(p) {
  const say = (title, text, button) => [h('div', { class: 'answer' }, h('h1', {}, title), h('p', {}, text)), button && h('div', { class: 'pad', style: 'padding-bottom:16px' }, button)];
  if (p.reason === 'christmas') return say('No buses on Christmas Day', 'They stop before midnight on Christmas Eve and come back on Boxing Day with a reduced service.');
  if (p.reason === 'to') return say('Past the last London bus', `The closest you can get is ${stopName(p.near.stop)}, ${(p.near.metres / 1000).toFixed(1)} km short.`, h('button', { class: 'big dark', onclick: () => choose({ name: p.near.stop.name, note: `Closest stop to ${S.to.name}`, lat: p.near.stop.lat, lon: p.near.stop.lon }) }, 'Go there instead'));
  if (p.reason === 'from') return say('No London buses here', `The nearest stop is ${stopName(p.near.stop)}, ${(p.near.metres / 1000).toFixed(1)} km away.`);
  if (p.reason === 'night') return say('Nothing runs right now', `The first trip that works leaves around ${clock(p.next)}.`, h('button', { class: 'big dark', onclick: () => { S.when = { mode: 'leave', at: p.next }; plan(); } }, `Show the ${clock(p.next)} trip`));
  return say('No way through by bus', 'Nothing on the bus network joins these two places, even with changes.');
}

// The journey as a line. The yellow behind it is the hour your fare buys: any
// tap that falls on yellow is free.
function strip(b, g) {
  const rows = [];
  const rides = b.legs.filter((l) => l.kind === 'bus');
  const bar = (a, z, until, { line, first, last }) => {
    const share = until <= a ? 0 : until >= z ? 100 : Math.round(((until - a) / (z - a)) * 100);
    return h('div', { class: 'bar' }, share > 0 && h('i', { class: `paid ${first ? 'first' : ''} ${last || share < 100 ? 'end' : ''}`, style: share < 100 ? `bottom:auto;height:${share}%` : '' }), line && h('i', { class: line }), h('span', { class: 'dot' }));
  };
  const leg = (time, line, ...c) => h('div', { class: 'leg' }, h('time', {}, clock(time)), line, h('div', { class: 'c' }, c));
  if (b.walk >= 75) rows.push(leg(b.due ? b.legs[0].start - b.walk * 1000 : S.plan.leave, bar(0, 1, 0, { line: 'foot-path' }), h('b', {}, `Walk ${mins(b.walk)} min`), h('p', {}, `to ${stopName(g.stop)}`)));
  let n = 0;
  b.legs.forEach((l, i) => {
    if (l.kind !== 'bus') return;
    const walk = b.legs[i + 1]?.kind === 'walk' && b.legs[i + 1], next = rides[++n];
    const others = l.any.filter((x) => x.id !== l.line.id);
    const spare = Math.floor((l.hourEnd - l.start) / 60_000);
    const cost = l.pays ? `This one starts a new ${money(FARE.single)} hour.` : l.hourEnd === Infinity ? 'Free, because you’ll have reached the daily cap.' : spare < 3 ? `Tap in by ${clock(l.hourEnd)} and it’s free, but that will be close.` : `Tap in by ${clock(l.hourEnd)} and it’s free, ${spare} min to spare.`;
    rows.push(leg(l.start, bar(l.start, l.end, l.hourEnd, { line: `ride ${l.line.night ? 'night' : ''}`, first: n === 1 || l.pays }),
      h('div', { class: 'plates' }, plate(l.line, 's'), n > 1 && others.slice(0, 5).map((x) => plate(x, 's'))),
      h('p', {}, n === 1 ? `Towards ${b.dest || l.towards}. ${l.stops} stop${l.stops > 1 ? 's' : ''}, ${mins((l.end - l.start) / 1000)} min.` : `${others.length ? 'Whichever comes first. ' : ''}${cost}`)));
    const until = next ? next.start : walk ? walk.end : l.end + 1;
    rows.push(leg(l.end, bar(l.end, until, next || walk ? l.hourEnd : 0, { line: walk && 'foot-path', last: !next }),
      h('b', {}, `Off at ${l.to.name}`), rings(!next) && h('p', { class: 'bell' }, icon('bell'), l.stops > 2 ? 'Rings 2 stops before, and here' : 'Rings here'),
      walk && h('p', {}, walk.to ? `Walk ${mins((walk.end - walk.start) / 1000)} min to ${stopName(walk.to)}.` : `Walk ${mins((walk.end - walk.start) / 1000)} min.`)));
  });
  rows.push(h('div', { class: 'leg last' }, h('time', {}, clock(b.arrive)), h('div', { class: 'bar' }, h('span', { class: 'dot' })), h('div', { class: 'c' }, h('b', {}, S.to.name), S.to.note && h('p', {}, S.to.note))));
  return h('div', { class: 'strip' }, rows);
}
const rings = (final) => final || set.changes;

// ---- on the bus ------------------------------------------------------------------------------

async function board(b) {
  const first = b.legs[0];
  const rides = b.legs.filter((l) => l.kind === 'bus');
  tapIn();
  S.ride = {
    line: first.line, vehicle: b.vehicle, e: first.e, off: first.off, start: Date.now(), at: first.e + 1, stop: first.to, stops: [],
    final: rides.length === 1, after: b.legs.slice(1), next: null, to: S.to, rang: 0, arrive: b.arrive, options: (group()?.buses || []).filter((x) => x.take).map((x) => ({ key: x.key, line: x.line })),
  };
  S.lastPlan = { group: group(), to: S.to };
  S.follow = true;
  save('ride', S.ride);
  Places.used(S.to);
  Alarm.arm(alarmInfo());
  Map.journey(null); Map.liveBuses([], {});
  go('ride');
  drawRide();
  ask('ahead', { e: first.e, off: first.off }).then(({ stops }) => { if (S.ride) { S.ride.stops = stops; save('ride', S.ride); Alarm.update(alarmInfo()); draw(); } });
  tick();
}
const alarmInfo = () => {
  const r = S.ride;
  return { line: r.line.name, title: `Off at ${r.stop.name}`, final: r.final, on: rings(r.final), stops: r.stops.map((s) => ({ name: s.name, lat: s.lat, lon: s.lon })), vehicle: r.vehicle, stopIds: r.stops.map((s) => s.id), rang: r.rang };
};

let ticking = false, tickTimer = null, lastTick = 0;
async function tick(force = false) {
  const r = S.ride;
  if (!r) return;
  clearTimeout(tickTimer);
  tickTimer = setTimeout(() => tick(true), 10_000);
  if (ticking || (!force && Date.now() - lastTick < 4000)) return;
  ticking = true; lastTick = Date.now();
  try {
    const t = await ask('track', { ride: { e: r.e, off: r.off, at: r.at, vehicle: r.vehicle, start: r.start }, gps: S.gps && Date.now() - S.gps.at < 25_000 ? S.gps : null, to: r.to && { lat: r.to.lat, lon: r.to.lon }, hourEnd: hourEnd(), capped: capped(), maxWalk: set.walk * 60 });
    if (S.ride !== r) return;
    r.at = Math.max(r.at, t.next); r.toGo = t.toGo; r.eta = t.eta; r.tracked = t.tracked; r.better = t.better || null;
    const close = t.metres !== null && t.metres < 190;
    if (rings(r.final)) {
      const total = r.off - r.e;
      if (r.rang < 1 && total > 2 && t.toGo <= 2 && t.toGo > 1) sound(1);
      else if (r.rang < 2 && t.toGo <= 1 && (close || t.eta - Date.now() < 40_000 || t.toGo === 0)) sound(2);
      else if (r.rang < 1 && total > 2 && t.toGo <= 1) sound(1);
    }
    save('ride', r);
    if (S.view === 'ride') { draw(); if (S.gps && S.follow) Map.centre(S.gps, 14.4, padding()); }
  } catch { /* try again on the next beat */ } finally { ticking = false; }
}

function sound(stage) {
  const r = S.ride;
  r.rang = stage; save('ride', r);
  Alarm.ring({ stage, stop: r.stop.name });
  showAlarm(stage);
}
function showAlarm(stage) {
  const r = S.ride, box = $('alarm');
  const next = r.after.find((l) => l.kind === 'bus');
  box.replaceChildren(
    stage === 1
      ? h('div', {}, h('div', { class: 'n' }, '2'), h('h1', {}, 'stops to go'), h('p', {}, `Get off at ${r.stop.name}.`))
      : h('div', {}, h('h1', {}, 'Get off here'), h('p', {}, r.stop.name), h('p', {}, next ? `Then the ${next.line.name}${next.from.n !== r.stop.n ? ` from ${stopName(next.from)}` : ' from the same stop'}.` : r.after.length ? `Then a ${mins((r.after[0].end - r.after[0].start) / 1000)} min walk.` : '')),
    h('button', { class: 'big', onclick: stopAlarm }, 'Stop the alarm'));
  box.hidden = false;
  box.querySelector('button').focus();
}
function stopAlarm() { Alarm.hush(); $('alarm').hidden = true; }
// The iPhone app watches the ride itself and calls these.
window.azleemAlarmStopped = () => { $('alarm').hidden = true; };
window.azleemRing = (stage) => { if (S.ride) { S.ride.rang = Math.max(S.ride.rang, stage); save('ride', S.ride); showAlarm(stage); } };
window.azleemSay = (text) => toast(text);
window.azleemNoLocation = () => { S.gpsError = 'off'; draw(); };

function rideView() {
  const r = S.ride;
  if (!r) return [[], null];
  const total = Math.max(1, r.off - r.e), done = Math.max(0, Math.min(total, r.at - r.e - 1));
  const togo = r.toGo ?? total;
  const end = hourEnd();
  const next = r.after.find((l) => l.kind === 'bus');
  const at = r.stops[Math.min(done + 1, r.stops.length - 1)];
  const body = [
    h('div', { class: 'aboard' },
      h('div', { class: 'plates', style: 'align-items:center;gap:12px' }, plate(r.line), h('button', { class: 'link small soft', onclick: () => { S.bus = !S.bus; draw(); } }, r.vehicle && r.tracked === false ? 'Not showing live. Wrong bus?' : 'Wrong bus?')),
      S.bus && h('div', { class: 'plates', style: 'margin-top:12px' }, r.options.map((o) => h('button', { onclick: () => swapBus(o.key) }, plate(o.line, o.line.id === r.line.id ? '' : 'off')))),
      h('h1', {}, `Off at ${r.stop.name}`),
      h('p', { class: 'togo' }, togo > 0 ? `${togo} stop${togo === 1 ? '' : 's'} to go${r.eta > Date.now() - 30_000 ? `, about ${clock(r.eta)}` : ''}` : 'You should be there now'),
      stopLine(total, done, rings(r.final)),
      h('div', { class: 'ends' }, h('span', {}, at ? `Next stop: ${at.name}` : ''), !rings(r.final) && h('span', {}, 'Alarm is off for changes'))),
    r.better && h('div', { class: 'note' }, h('p', {}, h('b', {}, `Get off at ${r.better.stop.name} instead. `), r.better.keepsFree ? 'Traffic is slow, and changing there keeps your next bus free.' : `It’s ${mins(r.better.saves)} min quicker from there now.`), h('button', { class: 'link', style: 'margin-top:6px', onclick: () => { r.off = r.better.off; r.stop = r.better.stop; r.rang = 0; r.after = []; r.better = null; r.toGo = null; ask('ahead', { e: r.e, off: r.off }).then(({ stops }) => { r.stops = stops; save('ride', r); Alarm.update(alarmInfo()); draw(); }); tick(true); } }, 'Change my stop')),
    next && h('div', { class: 'left' }, h('div', { class: 'plates', style: 'align-items:center;gap:10px' }, h('span', {}, 'Then'), [...new globalThis.Map([[next.line.id, next.line], ...next.any.map((x) => [x.id, x])]).values()].slice(0, 5).map((l) => plate(l, 's')), h('span', {}, next.from.n === r.stop.n ? 'from the same stop' : `from ${stopName(next.from)}`))),
    end && !capped() && h('div', { class: 'left' }, h('p', {}, h('b', {}, `Free buses until ${clock(end)}`), `, ${mins((end - Date.now()) / 1000)} min left to tap in`), h('div', { class: 'tube' }, h('i', { style: `width:${Math.max(0, Math.min(100, ((end - Date.now()) / HOUR) * 100))}%` }))),
  ];
  return [body, [h('div', { class: 'pair' }, h('button', { class: 'big plain', onclick: endTrip }, 'End trip'), h('button', { class: 'big dark', onclick: alight }, 'I’m off the bus'))]];
}

function stopLine(total, done, bells) {
  const W = 353, x = (i) => 11 + ((W - 22) * i) / total, Y = 37;
  const big = total > 26 ? 1.6 : 2.6;
  const ring = bells ? (total > 2 ? [total - 2, total] : [total]) : [];
  const bell = (i) => `<g transform="translate(${x(i) - 10} 3) scale(.84)"><path d="M5 17h14l-1.600-2.300V11a5.400 5.400 0 0 0-10.800 0v3.700L5 17ZM10 20h4" fill="none" stroke="currentColor" stroke-width="2.400" stroke-linecap="round" stroke-linejoin="round"/></g>`;
  let dots = '';
  for (let i = 1; i < total; i++) dots += `<circle cx="${x(i)}" cy="${Y}" r="${big}" fill="${i <= done ? '#fff' : 'var(--paper)'}"/>`;
  const box = h('div', { class: 'line', 'aria-hidden': 'true' });
  box.innerHTML = `<svg viewBox="0 0 ${W} 50"><path d="M${x(0)} ${Y}H${x(total)}" stroke="var(--line)" stroke-width="9" stroke-linecap="round"/>${done ? `<path d="M${x(0)} ${Y}H${x(done)}" stroke="var(--${S.ride.line.night ? 'night' : 'bus'})" stroke-width="9" stroke-linecap="round"/>` : ''}${dots}<circle cx="${x(total)}" cy="${Y}" r="7" fill="var(--paper)" stroke="var(--ink)" stroke-width="4"/>${done < total ? `<circle cx="${x(done)}" cy="${Y}" r="9" fill="var(--ink)"/>` : ''}${ring.map(bell).join('')}</svg>`;
  return box;
}

function swapBus(key) {
  const g = S.lastPlan?.group, b = g?.buses.find((x) => x.key === key), r = S.ride;
  S.bus = false;
  if (!b || !r) { draw(); return; }
  const first = b.legs[0];
  Object.assign(r, { line: first.line, vehicle: b.vehicle, e: first.e, off: first.off, at: first.e + 1, stop: first.to, stops: [], final: b.legs.filter((l) => l.kind === 'bus').length === 1, after: b.legs.slice(1), rang: 0, toGo: null, eta: null });
  ask('ahead', { e: r.e, off: r.off }).then(({ stops }) => { r.stops = stops; save('ride', r); Alarm.update(alarmInfo()); draw(); drawRide(); });
  draw(); tick(true);
}

function drawRide() {
  const r = S.ride;
  if (!r) return;
  Map.destination(r.to);
  drawing = ++seq;
  const mine = drawing;
  const row = { legs: [{ kind: 'bus', e: r.e, off: r.off, line: r.line, start: r.start, end: r.eta || r.start + 1, hourEnd: Infinity }, ...r.after], walk: 0 };
  const listen = ({ data }) => {
    if (data.type !== 'draw' || data.token !== mine || !S.ride) return;
    Map.journey({ legs: data.legs, halts: [{ ...r.stop, letter: '' }] });
    Map.fit(data.legs[0].path, padding());
  };
  worker.addEventListener('message', listen);
  setTimeout(() => worker.removeEventListener('message', listen), 12_000);
  worker.postMessage({ type: 'draw', id: mine, token: mine, row, from: null, to: r.to });
}

function finishRide() {
  clearTimeout(tickTimer);
  Alarm.disarm(); $('alarm').hidden = true;
  S.ride = null; S.bus = false; save('ride', null);
}
function alight() {
  const r = S.ride;
  finishRide();
  if (!r.to) { go('home'); return; }
  S.from = null; S.when = { mode: 'now', at: null }; S.walkIt = null; S.plan = null; drawnKey = '';
  const near = S.gps && Date.now() - S.gps.at < 60_000 ? S.gps : { lat: r.stop.lat, lon: r.stop.lon };
  if (!S.gps) S.from = { name: r.stop.name, lat: r.stop.lat, lon: r.stop.lon };
  if (metres(near.lat, near.lon, r.to.lat, r.to.lon) < 120) { go('home'); toast(`You’re at ${r.to.name}.`); return; }
  go('route', { to: r.to });
  plan();
}
function endTrip() {
  // Ending straight away means it was pressed by mistake, so the fare goes too.
  if (S.ride && Date.now() - S.ride.start < 120_000 && S.taps.length) untap(S.taps[S.taps.length - 1].at);
  finishRide(); go('home');
}

// ---- settings ----------------------------------------------------------------------------------

function settingsView() {
  const toggle = (label, note, key) => h('button', { class: 'set', role: 'switch', 'aria-checked': String(!!set[key]), onclick: () => { set[key] = !set[key]; save('settings', set); draw(); } }, h('div', { class: 't' }, label, note && h('span', {}, note)), h('span', { class: 'switch', 'aria-checked': String(!!set[key]) }));
  const walk = h('input', { type: 'range', min: 5, max: 30, step: 5, value: set.walk, 'aria-label': 'Longest walk in minutes', oninput: (e) => { set.walk = +e.target.value; save('settings', set); lab.textContent = `Longest walk: ${set.walk} min at a time`; } });
  const lab = h('div', {}, `Longest walk: ${set.walk} min at a time`);
  const saver = (as, label) => h('button', { class: 'link', onclick: () => go('search', { asking: 'save', saveAs: as }) }, label);
  const mine = Places.all();
  return [[
    h('div', { class: 'trip', style: 'padding-bottom:10px' }, h('div', { class: 't' }, h('h2', {}, 'Your places')), h('button', { class: 'icon', 'aria-label': 'Close', onclick: () => go('home') }, icon('close'))),
    ...mine.map((p) => h('div', { class: 'set' }, icon(p.kind === 'place' ? 'place' : p.kind), h('div', { class: 't' }, p.name, p.note && h('span', {}, p.note)), h('button', { class: 'icon', 'aria-label': `Remove ${p.name}`, onclick: () => { if (S.sure === p.id) { Places.remove(p.id); S.sure = null; } else S.sure = p.id; draw(); } }, S.sure === p.id ? h('b', {}, 'Sure?') : icon('trash')))),
    h('div', { class: 'set', style: 'gap:22px;flex-wrap:wrap' }, !mine.some((p) => p.kind === 'home') && saver('home', 'Add home'), !mine.some((p) => p.kind === 'work') && saver('work', 'Add work'), saver('place', 'Add a place'), h('button', { class: 'link', onclick: paste }, 'Paste my places'), mine.length > 0 && h('button', { class: 'link', onclick: copy }, 'Copy my places')),
    S.pasting && h('div', { class: 'set' }, h('div', { class: 't' }, h('input', { type: 'text', placeholder: 'Paste the code here', 'aria-label': 'Places code', autocomplete: 'off', onchange: (e) => takeCode(e.target.value) }))),
    ...today().map((t) => h('div', { class: 'set' }, h('div', { class: 't' }, `Tapped in at ${clock(t.at)}`, h('span', {}, t.fare ? money(t.fare) : 'Free, inside the hour')), h('button', { class: 'link', onclick: () => { untap(t.at); draw(); } }, 'Undo'))),
    h('div', { class: 'set' }, h('div', { class: 't' }, lab, walk)),
    toggle('Alarm when I change buses', 'Your final stop always rings.', 'changes'),
    h('button', { class: 'set', onclick: testAlarm }, h('div', { class: 't' }, 'Hear the alarm', h('span', {}, Alarm.isNative() ? 'Rings even when the phone is locked or on silent.' : 'Keep the app open on your trip. iPhone can silence web apps once the screen locks.')), icon('bell')),
    h('div', { class: 'set' }, h('div', { class: 't' }, h('label', { for: 'key' }, 'TfL key (optional)'), h('span', {}, 'Free from api-portal.tfl.gov.uk. Refreshes live times faster.'), h('input', { id: 'key', type: 'text', value: set.key, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', onchange: (e) => { set.key = e.target.value.trim(); save('settings', set); worker.postMessage({ type: 'key', key: set.key }); } }))),
    h('div', { class: 'about small soft' },
      h('p', {}, `A fare is ${money(FARE.single)} and covers every bus you tap onto within an hour of your first tap, on the same card or phone. You never pay more than ${money(FARE.cap)} a day.`),
      h('p', {}, 'Your places and trips stay on this phone.'),
      h('p', {}, `Bus routes from ${S.built ? date(Date.parse(S.built)) : 'TfL'}. Powered by TfL Open Data. Contains OS data © Crown copyright and database rights, and Royal Mail data. Map © OpenStreetMap contributors, OpenMapTiles, OpenFreeMap.`)),
  ], null];
}
async function paste() {
  let text = '';
  try { text = await navigator.clipboard.readText(); } catch { S.pasting = true; go('settings'); return; }
  takeCode(text);
}
function copy() {
  navigator.clipboard.writeText(Places.exportCode()).then(() => toast('Copied. On your other phone, open Settings here and tap Paste my places.'), () => toast('That couldn’t be copied. Try again.'));
}
function takeCode(text) {
  S.pasting = false;
  try { const n = Places.importCode(text); toast(n ? `Added ${n} place${n > 1 ? 's' : ''}.` : 'There’s no places code there. Copy the whole code and try again.'); } catch { toast('That code didn’t work. Copy the whole code and try again.'); }
  draw();
  look();
}
function testAlarm() {
  Alarm.arm({ line: '', title: 'Alarm test', stops: [], on: false, final: true, test: true });
  Alarm.ring({ stage: 2, stop: 'Alarm test' });
  const box = $('alarm');
  box.replaceChildren(h('div', {}, h('h1', {}, 'This is the alarm'), h('p', {}, 'It rings 2 stops before you get off, and again at your stop.')), h('button', { class: 'big', onclick: () => { Alarm.hush(); Alarm.disarm(); box.hidden = true; } }, 'Stop the alarm'));
  box.hidden = false;
}

// ---- the panel -----------------------------------------------------------------------------------

const sheet = $('sheet');
let y = 0;
function stopsAt() {
  const H = innerHeight;
  const safe = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sb')) || 0;
  const mid = { home: 0.44, route: 0.62, ride: 0.6 }[S.view] || 0.5;
  return { full: 0, mid: Math.round(H * (1 - mid)), low: H - 150 - safe };
}
function dock(at) {
  S.at = at;
  y = stopsAt()[at];
  sheet.classList.toggle('full', at === 'full');
  setY();
  tint();
}
function setY() {
  sheet.style.setProperty('--y', `${y}px`);
  document.documentElement.style.setProperty('--sheet-h', `${innerHeight - y}px`);
  $('view').style.setProperty('--hidden', `${y}px`);
}
// The strip behind the iPhone's clock takes its colour from the page.
const bars = [...document.querySelectorAll('meta[name=theme-color]')], ground = bars.map((m) => m.content);
const tint = () => bars.forEach((m, i) => { m.content = !$('alarm').hidden ? '#d4211c' : S.at === 'full' ? ['#ffffff', '#1c1f21'][i] : ground[i]; });
new MutationObserver(tint).observe($('alarm'), { attributes: true, attributeFilter: ['hidden'] });
const measure = () => $('view').style.setProperty('--act-h', `${$('act').offsetHeight}px`);
const padding = () => ({ top: 96, left: 34, right: 34, bottom: Math.min(innerHeight * 0.66, innerHeight - stopsAt()[S.at === 'full' ? 'mid' : S.at]) + 26 });

let pull = null;
sheet.addEventListener('touchstart', (e) => {
  if (e.touches.length > 1) return;
  pull = { y0: e.touches[0].clientY, x0: e.touches[0].clientX, from: y, t: performance.now(), grab: !!e.target.closest('.grab'), on: false };
}, { passive: true });
sheet.addEventListener('touchmove', (e) => {
  if (!pull || S.view === 'search') return;
  const dy = e.touches[0].clientY - pull.y0;
  if (!pull.on) {
    if (Math.abs(dy) < 7 || Math.abs(e.touches[0].clientX - pull.x0) > Math.abs(dy)) return;
    if (e.target.closest('input[type=range]')) { pull = null; return; }
    const inside = S.at === 'full' && !pull.grab && ($('view').scrollTop > 0 || dy < 0);
    if (inside) { pull = null; return; }
    pull.on = true; pull.y0 = e.touches[0].clientY; sheet.classList.add('drag');
  }
  e.preventDefault();
  y = Math.max(0, Math.min(stopsAt().low, pull.from + e.touches[0].clientY - pull.y0));
  setY();
}, { passive: false });
const drop = () => {
  if (!pull?.on) { pull = null; return; }
  sheet.classList.remove('drag');
  const moved = y - pull.from, fast = Math.abs(moved) / (performance.now() - pull.t) > 0.45;
  const s = stopsAt(), order = ['full', 'mid', 'low'];
  let to = order.reduce((a, b) => (Math.abs(s[b] - y) < Math.abs(s[a] - y) ? b : a));
  if (fast) to = moved < 0 ? (y < s.mid ? 'full' : 'mid') : y > s.mid ? 'low' : 'mid';
  pull = null;
  if (S.view === 'settings' && to !== 'full') { go('home'); return; }
  dock(to);
};
sheet.addEventListener('touchend', drop);
sheet.addEventListener('touchcancel', drop);
sheet.querySelector('.grab').addEventListener('click', () => dock(S.at === 'full' ? 'mid' : 'full'));
addEventListener('resize', () => dock(S.at));
// Leave room to scroll results clear of the keyboard.
visualViewport?.addEventListener('resize', () => $('view').style.setProperty('--keys', `${Math.max(0, Math.round(innerHeight - visualViewport.height))}px`));

// ---- start ------------------------------------------------------------------------------------------

const last = load('last', null) || Places.all().find((p) => p.kind === 'home') || { lat: 51.5073, lon: -0.1276, zoom: 11.5 };
dock('mid');
if (S.ride && Date.now() - S.ride.start < 3 * HOUR) { S.to = S.ride.to; S.view = 'ride'; } else S.ride = null;
draw();
document.body.append(h('a', { class: 'credit', href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, '© OpenStreetMap'));
Map.moved(() => { if (S.follow) { S.follow = false; over(); } });
Map.start($('map'), last).then(() => {
  if (S.gps) Map.user(S.gps);
  if (S.ride) drawRide();
  else if (S.view === 'route') drawJourney(true);
  else Map.centre(S.gps || last, S.gps ? 14.6 : last.zoom || 14.2, padding(), 0);
}).catch(() => toast('The map couldn’t load. Bus times still work.'));
ask('boot', { base: new URL('../', import.meta.url).href }).then((r) => { S.built = r.built; if (set.key) worker.postMessage({ type: 'key', key: set.key }); look(); if (S.view === 'route') plan(); }).catch(() => toast('Bus routes couldn’t load. Check your signal and open the app again.'));
locate();
if (S.ride) { Alarm.arm(alarmInfo()); tick(true); }

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { clearTimeout(timer); return; }
  Alarm.wake(); locate();
  if (S.view === 'route') plan({ quiet: true });
  if (S.view === 'home') { look(); draw(); }
  if (S.ride) tick(true);
});
setInterval(() => { if (!document.hidden && S.view === 'home') { over(); if (Date.now() - (S.glanceAt || 0) > 90_000) look(); } if (!document.hidden && S.view === 'route') over(); }, 20_000);

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
