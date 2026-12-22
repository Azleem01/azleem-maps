// The map: OpenStreetMap streets in our own colours, drawn by MapLibre, with
// the journey on top.
import { h, plate } from './dom.js';

let gl = null, map = null, dark = false, ready = false;
let me = null, goal = null, halts = [], buses = new Map(), last = null, onMove = null;
const waiting = [];

const SKIN = {
  light: { land: '#eef0ef', water: '#b9d2de', park: '#d3e2cd', build: '#e2e5e4', road: '#ffffff', edge: '#d5dad8', rail: '#c9cfcd', town: '#2f3638', street: '#626c6f', river: '#4f7f94', halo: '#ffffff', walk: '#000000', plain: '#ffffff', bus: '#d4211c', night: '#1d3d91' },
  dark: { land: '#16191b', water: '#10303f', park: '#1a2a1d', build: '#1f2426', road: '#333a3e', edge: '#0e1112', rail: '#2b3134', town: '#e2e6e7', street: '#97a1a5', river: '#6fa3b8', halo: '#16191b', walk: '#ffffff', plain: '#0e1112', bus: '#ee3a31', night: '#5b7fe0' },
};

const TILES = 'https://tiles.openfreemap.org/planet';
const wide = (a, b, c, d) => ['interpolate', ['exponential', 1.6], ['zoom'], 10, a, 13, b, 16, c, 19, d];

function style(c) {
  const base = new URL('../fonts/', import.meta.url).href;
  const roads = (id, classes, min, w, edge) => [
    ...(edge ? [{ id: id + '-edge', type: 'line', source: 'osm', 'source-layer': 'transportation', minzoom: min, filter: ['all', ['in', 'class', ...classes], ['!=', 'brunnel', 'tunnel']], layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': c.edge, 'line-width': edge } }] : []),
    { id, type: 'line', source: 'osm', 'source-layer': 'transportation', minzoom: min, filter: ['all', ['in', 'class', ...classes], ['!=', 'brunnel', 'tunnel']], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': c.road, 'line-width': w } },
  ];
  const name = ['coalesce', ['get', 'name:en'], ['get', 'name']];
  return {
    version: 8,
    'font-faces': { 'Cabin Medium': [{ url: base + 'cabin-map-medium.woff2' }], 'Cabin Bold': [{ url: base + 'cabin-map-bold.woff2' }] },
    sources: {
      osm: { type: 'vector', url: TILES },
      paid: { type: 'geojson', data: none() }, rides: { type: 'geojson', data: none() }, walks: { type: 'geojson', data: none() }, calls: { type: 'geojson', data: none() },
    },
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': c.land } },
      { id: 'park', type: 'fill', source: 'osm', 'source-layer': 'park', paint: { 'fill-color': c.park } },
      { id: 'green', type: 'fill', source: 'osm', 'source-layer': 'landuse', filter: ['in', 'class', 'cemetery', 'pitch', 'garden'], paint: { 'fill-color': c.park, 'fill-opacity': 0.7 } },
      { id: 'grass', type: 'fill', source: 'osm', 'source-layer': 'landcover', filter: ['in', 'class', 'grass', 'wood'], paint: { 'fill-color': c.park, 'fill-opacity': 0.8 } },
      { id: 'water', type: 'fill', source: 'osm', 'source-layer': 'water', filter: ['!=', 'brunnel', 'tunnel'], paint: { 'fill-color': c.water } },
      { id: 'build', type: 'fill', source: 'osm', 'source-layer': 'building', minzoom: 14.5, paint: { 'fill-color': c.build, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14.5, 0, 15.2, 1] } },
      { id: 'rail', type: 'line', source: 'osm', 'source-layer': 'transportation', minzoom: 12, filter: ['all', ['==', 'class', 'rail'], ['!=', 'brunnel', 'tunnel']], paint: { 'line-color': c.rail, 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.7, 17, 2.4] } },
      ...roads('path', ['path', 'pedestrian'], 15, ['interpolate', ['linear'], ['zoom'], 15, 0.8, 18, 3]),
      ...roads('small', ['service', 'track'], 15, wide(0, 0.4, 3, 9)),
      ...roads('street', ['minor'], 12.6, wide(0, 1.1, 6, 20), wide(0, 1.9, 7.6, 22)),
      ...roads('main', ['tertiary', 'secondary'], 11, wide(0.6, 2.2, 9, 26), wide(1.1, 3.4, 11, 29)),
      ...roads('trunk', ['primary', 'trunk', 'motorway'], 8, wide(1.2, 3.2, 11, 30), wide(2, 4.8, 13.4, 33)),
      { id: 'paid', type: 'line', source: 'paid', layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': '#ffd21f', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 12, 15, 20] } },
      { id: 'rides-edge', type: 'line', source: 'rides', layout: { 'line-cap': 'round', 'line-join': 'round' }, filter: ['==', ['get', 'free'], false], paint: { 'line-color': c.plain, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 8, 15, 12] } },
      { id: 'rides', type: 'line', source: 'rides', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['case', ['get', 'night'], c.night, c.bus], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4.5, 15, 7.5] } },
      { id: 'calls', type: 'circle', source: 'calls', minzoom: 12.4, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 12.4, 1.2, 15, 2.6], 'circle-color': '#ffffff' } },
      { id: 'walks', type: 'line', source: 'walks', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': c.walk, 'line-width': 5, 'line-dasharray': [0, 1.8] } },
      { id: 'road-name', type: 'symbol', source: 'osm', 'source-layer': 'transportation_name', minzoom: 12.5, filter: ['in', 'class', 'primary', 'secondary', 'tertiary', 'trunk', 'minor'], layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': ['Cabin Medium'], 'text-size': ['interpolate', ['linear'], ['zoom'], 12.5, 11.5, 17, 15], 'symbol-spacing': 320, 'text-max-angle': 32, 'text-padding': 8 }, paint: { 'text-color': c.street, 'text-halo-color': c.halo, 'text-halo-width': 1.6 } },
      { id: 'water-name', type: 'symbol', source: 'osm', 'source-layer': 'water_name', minzoom: 11, layout: { 'symbol-placement': 'line-center', 'text-field': name, 'text-font': ['Cabin Medium'], 'text-size': 14, 'text-letter-spacing': 0.04 }, paint: { 'text-color': c.river, 'text-halo-color': c.water, 'text-halo-width': 1 } },
      { id: 'area', type: 'symbol', source: 'osm', 'source-layer': 'place', maxzoom: 15.5, filter: ['in', 'class', 'suburb', 'quarter', 'neighbourhood', 'town', 'village'], layout: { 'text-field': name, 'text-font': ['Cabin Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 10, 12.5, 14, 17], 'text-max-width': 7, 'text-padding': 10, 'symbol-sort-key': ['get', 'rank'] }, paint: { 'text-color': c.town, 'text-halo-color': c.halo, 'text-halo-width': 1.8 } },
      { id: 'city', type: 'symbol', source: 'osm', 'source-layer': 'place', maxzoom: 11, filter: ['==', 'class', 'city'], layout: { 'text-field': name, 'text-font': ['Cabin Bold'], 'text-size': 22 }, paint: { 'text-color': c.town, 'text-halo-color': c.halo, 'text-halo-width': 2 } },
    ],
  };
}
const none = () => ({ type: 'FeatureCollection', features: [] });
const feat = (path, props = {}) => ({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: path } });

export async function start(el, centre) {
  gl = await import('../vendor/maplibre-gl.mjs');
  gl.setWorkerUrl(new URL('../vendor/maplibre-gl-worker.mjs', import.meta.url).href);
  const night = matchMedia('(prefers-color-scheme: dark)');
  dark = night.matches;
  map = new gl.Map({
    container: el, style: style(SKIN[dark ? 'dark' : 'light']), center: [centre.lon, centre.lat], zoom: centre.zoom || 14.2,
    attributionControl: false, minZoom: 8, maxZoom: 18.5, dragRotate: false, pitchWithRotate: false, fadeDuration: 120, maxBounds: [[-1.4, 50.9], [1.0, 52.1]],
  });
  map.touchZoomRotate.disableRotation();
  night.addEventListener('change', () => { dark = night.matches; ready = false; map.setStyle(style(SKIN[dark ? 'dark' : 'light'])); map.once('styledata', () => { ready = true; if (last) journey(last); }); });
  const near = () => { el.dataset.near = map.getZoom() > 13.4; };
  map.on('zoomend', near); near();
  map.on('dragstart', () => onMove?.());
  map.on('load', () => { ready = true; for (const f of waiting.splice(0)) f(); });
  map.on('error', () => { /* a missing tile is not worth a message */ });
  return map;
}
const whenReady = (f) => (ready ? f() : waiting.push(f));
export const moved = (f) => { onMove = f; };

export function user(p) {
  if (!map) return;
  if (!me) { const el = h('div', { class: 'me', 'aria-label': 'You are here' }); me = { el, m: new gl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map) }; }
  me.m.setLngLat([p.lon, p.lat]);
  const has = Number.isFinite(p.head) && p.head !== null;
  me.el.style.setProperty('--has-head', has ? 1 : 0);
  if (has) me.el.style.setProperty('--head', `${p.head}deg`);
}

export function destination(p) {
  if (!map) return;
  goal?.remove(); goal = null;
  if (!p) return;
  const el = h('div', { class: 'goal' });
  el.innerHTML = `<svg viewBox="0 0 30 38" aria-hidden="true"><path d="M15 37C15 37 28 23.500 28 14.500a13 13 0 0 0-26 0C2 23.500 15 37 15 37Z" fill="${dark ? '#fff' : '#000'}" stroke="${dark ? '#000' : '#fff'}" stroke-width="2"/><rect x="10" y="9.500" width="10" height="10" fill="${dark ? '#000' : '#fff'}"/></svg>`;
  goal = new gl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lon, p.lat]).addTo(map);
}

export function journey(j) {
  last = j;
  whenReady(() => {
    const set = (id, fs) => map.getSource(id)?.setData({ type: 'FeatureCollection', features: fs });
    const legs = j ? j.legs : [];
    const rides = legs.filter((l) => l.kind === 'bus');
    set('paid', rides.filter((l) => l.paid).map((l) => feat(l.paid)));
    set('rides', rides.map((l) => feat(l.path, { night: !!l.night, free: !!l.paid })));
    set('walks', legs.filter((l) => l.kind === 'walk').map((l) => feat(l.path)));
    set('calls', rides.flatMap((l) => l.stops.map((c) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: c } }))));
  });
  halts.forEach((m) => m.remove()); halts = [];
  if (!j || !map) return;
  for (const s of j.halts || []) {
    const el = h('button', { class: `halt ${s.letter ? '' : 'small'} ${s.alt ? 'alt' : ''} ${s.change ? 'change' : ''}`, 'aria-label': `${s.name} ${s.letter || ''}`, onclick: s.tap || null }, s.letter || '');
    halts.push(new gl.Marker({ element: el }).setLngLat([s.lon, s.lat]).addTo(map));
  }
}

// Plates that move along the road where TfL says each bus is.
export function liveBuses(rows, at) {
  if (!map) return;
  const seen = new Set();
  for (const r of rows) {
    const p = at[r.key];
    if (!p) continue;
    seen.add(r.key);
    let b = buses.get(r.key);
    if (!b) {
      const el = h('div', {}, plate(r.line, 's'));
      b = { m: new gl.Marker({ element: el }).setLngLat(p).addTo(map), at: p };
      buses.set(r.key, b);
      continue;
    }
    glide(b, p);
  }
  for (const [k, b] of buses) if (!seen.has(k)) { b.m.remove(); buses.delete(k); }
}
function glide(b, to) {
  const from = b.at, t0 = performance.now();
  b.at = to; b.run = (b.run || 0) + 1;
  const run = b.run;
  if (Math.hypot(from[0] - to[0], from[1] - to[1]) > 0.02 || matchMedia('(prefers-reduced-motion: reduce)').matches) { b.m.setLngLat(to); return; }
  const step = (t) => {
    if (b.run !== run) return;
    const f = Math.min(1, (t - t0) / 1800);
    b.m.setLngLat([from[0] + (to[0] - from[0]) * f, from[1] + (to[1] - from[1]) * f]);
    if (f < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export function fit(points, pad, max = 16) {
  if (!map || points.length < 1) return;
  let w = 180, s = 90, e = -180, n = -90;
  for (const [x, y] of points) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  const H = map.getContainer().clientHeight, spare = H - pad.top - pad.bottom;
  if (spare < 90) pad = { ...pad, bottom: Math.max(20, pad.bottom - (90 - spare)) };
  map.fitBounds([[w, s], [e, n]], { padding: pad, maxZoom: max, duration: 700 });
}
// Shifted rather than padded: MapLibre keeps padding for good, and the next fit
// would add its own on top and give up for lack of room.
export function centre(p, zoom, pad, duration = 600) {
  map?.easeTo({ center: [p.lon, p.lat], zoom: zoom ?? map.getZoom(), offset: [(pad.left - pad.right) / 2, (pad.top - pad.bottom) / 2], duration });
}
export const raw = () => map;
