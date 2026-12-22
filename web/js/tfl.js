// Live data from Transport for London's open API. No key is needed, but without
// one TfL allows about 50 requests a minute, so requests are counted here and
// the least important ones wait their turn.

const API = 'https://api.tfl.gov.uk';
let key = '';
let sent = [];

export const setKey = (k) => { key = (k || '').trim(); };
export const roomLeft = () => {
  const now = Date.now();
  sent = sent.filter((t) => now - t < 60_000);
  return (key ? 400 : 46) - sent.length;
};

export class Busy extends Error {}

async function get(path, { keep = 1, timeout = 9000 } = {}) {
  if (roomLeft() < keep) throw new Busy('Too many TfL requests this minute');
  sent.push(Date.now());
  const url = API + path + (key ? (path.includes('?') ? '&' : '?') + 'app_key=' + encodeURIComponent(key) : '');
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (r.status === 429) { for (let i = 0; i < 20; i++) sent.push(Date.now()); throw new Busy('TfL asked us to slow down'); }
  if (!r.ok) throw new Error(`TfL ${r.status}`);
  return r.json();
}

const bus = (p) => ({
  line: p.lineId,
  vehicle: p.vehicleId,
  stop: p.naptanId,
  due: Date.parse(p.expectedArrival),
  dir: p.direction === 'inbound' ? 1 : p.direction === 'outbound' ? 0 : -1,
  destId: p.destinationNaptanId || '',
  dest: p.destinationName || '',
  letter: /^[A-Z]{1,2}\d?$/.test(p.platformName || '') ? p.platformName : '',
});

export async function arrivalsAt(stopId) {
  const list = await get(`/StopPoint/${encodeURIComponent(stopId)}/Arrivals`);
  return list.filter((p) => p.modeName === 'bus' || !p.modeName).map(bus).sort((a, b) => a.due - b.due);
}

// Every upcoming stop for up to 24 buses at once.
export async function follow(vehicles) {
  const ids = [...new Set(vehicles)].filter(Boolean).slice(0, 24);
  const out = new Map();
  if (!ids.length) return out;
  const list = await get(`/Vehicle/${ids.map(encodeURIComponent).join(',')}/Arrivals`);
  for (const p of list) {
    const b = bus(p);
    if (!out.has(b.vehicle)) out.set(b.vehicle, []);
    out.get(b.vehicle).push(b);
  }
  for (const v of out.values()) v.sort((a, b) => a.due - b.due);
  return out;
}

export async function lineNotices(lines) {
  if (!lines.length) return [];
  const list = await get(`/Line/${lines.map(encodeURIComponent).join(',')}/Status`, { keep: 6 });
  const out = [];
  for (const l of list) for (const s of l.lineStatuses || []) {
    if (s.statusSeverity === 10 || !s.reason) continue;
    out.push({ line: l.id, name: l.name, text: tidy(s.reason, l.name) });
  }
  return out;
}

export async function closedStops(ids) {
  if (!ids.length) return [];
  const list = await get(`/StopPoint/${ids.map(encodeURIComponent).join(',')}/Disruption`, { keep: 6 });
  return list
    .filter((d) => /clos/i.test(d.type || '') || /(stop|closed).*(closed|not in use|suspended)/i.test(d.description || ''))
    .map((d) => ({ stop: d.stationAtcoCode || d.atcoCode, text: tidy(d.description || '') }));
}

const tidy = (s, name = '') =>
  s.replace(/\s+/g, ' ').replace(new RegExp(`^(route )?${name}\\s*:\\s*`, 'i'), '').trim();

// ---- walking times on real streets -----------------------------------------

const FOOT = 'https://routing.openstreetmap.de/routed-foot';
const pt = (p) => `${p[1].toFixed(5)},${p[0].toFixed(5)}`;

// Seconds from one point to each of the others, in one request.
export async function walkTable(from, others) {
  const list = others.slice(0, 98);
  const r = await fetch(`${FOOT}/table/v1/foot/${[from, ...list].map(pt).join(';')}?sources=0&annotations=duration`, { signal: AbortSignal.timeout(7000) });
  if (!r.ok) throw new Error(`walking times ${r.status}`);
  const d = await r.json();
  return d.durations[0].slice(1);
}

export async function walkPath(a, b) {
  const r = await fetch(`${FOOT}/route/v1/foot/${pt(a)};${pt(b)}?overview=full&geometries=geojson`, { signal: AbortSignal.timeout(7000) });
  if (!r.ok) throw new Error(`walking route ${r.status}`);
  const d = await r.json();
  if (!d.routes || !d.routes.length) throw new Error('no walking route');
  return { path: d.routes[0].geometry.coordinates, secs: d.routes[0].duration, metres: d.routes[0].distance };
}
