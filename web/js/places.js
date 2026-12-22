// Your places, what you usually do at this time of day, and address search.
import { load, save } from './store.js';
import { metres } from './engine.js';

let places = load('places', []);
export const all = () => places;
export const get = (id) => places.find((p) => p.id === id);

const newId = () => Math.random().toString(36).slice(2, 9);

export function add(p) {
  const have = places.find((x) => metres(x.lat, x.lon, p.lat, p.lon) < 40);
  if (have) { Object.assign(have, { name: p.name || have.name, note: p.note ?? have.note, kind: p.kind || have.kind }); save('places', places); return have; }
  const x = { id: newId(), kind: 'place', uses: [], ...p };
  places.push(x);
  save('places', places);
  return x;
}
export function remove(id) { places = places.filter((p) => p.id !== id); save('places', places); }
export function rename(id, name) { const p = get(id); if (p && name.trim()) { p.name = name.trim(); save('places', places); } }

// Remember a trip so the list learns the week: Mondays at 9 means lectures.
export function used(dest) {
  let p = dest.id && get(dest.id);
  if (!p) p = places.find((x) => metres(x.lat, x.lon, dest.lat, dest.lon) < 60) || add({ name: dest.name, note: dest.note, lat: dest.lat, lon: dest.lon, seen: true });
  p.uses = [...(p.uses || []), Date.now()].slice(-60);
  save('places', places);
}

// Most likely destinations first, given the time, the day and where you are.
export function likely(here, now = Date.now()) {
  const d = new Date(now), hour = d.getHours() + d.getMinutes() / 60, day = d.getDay();
  const weekend = (x) => x === 0 || x === 6;
  return places
    .filter((p) => !here || metres(here.lat, here.lon, p.lat, p.lon) > 220)
    .map((p, i) => {
      let s = { home: 1.2, work: 0.9, study: 0.9 }[p.kind] || 0.3;
      if (p.kind === 'home') s += hour >= 15 || hour < 4 ? 1.4 : 0.2;
      if ((p.kind === 'work' || p.kind === 'study') && hour >= 5 && hour < 13 && !weekend(day)) s += 1;
      for (const t of p.uses || []) {
        const u = new Date(t);
        const gap = Math.min(Math.abs(u.getHours() + u.getMinutes() / 60 - hour), 24 - Math.abs(u.getHours() + u.getMinutes() / 60 - hour));
        const age = (now - t) / 86_400_000;
        s += Math.exp(-(gap * gap) / 4.5) * Math.exp(-age / 30) * (u.getDay() === day ? 1.6 : weekend(u.getDay()) === weekend(day) ? 1 : 0.35);
      }
      return { p, s: s - i * 0.001 };
    })
    .sort((a, b) => b.s - a.s).map((x) => x.p);
}

// ---- moving places between phones and browsers -------------------------------

const b64 = { from: (s) => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/')))), to: (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') };
export const exportCode = () => b64.to(JSON.stringify(places.map(({ name, note, lat, lon, kind }) => [name, note || '', +lat.toFixed(5), +lon.toFixed(5), kind])));
export function importCode(code) {
  const m = String(code).match(/[A-Za-z0-9_-]{24,}/g);
  if (!m) return 0;
  const list = JSON.parse(b64.from(m.sort((a, b) => b.length - a.length)[0]));
  let n = 0;
  for (const [name, note, lat, lon, kind] of list) {
    if (typeof name !== 'string' || !(lat > 49 && lat < 61) || !(lon > -9 && lon < 3)) continue;
    add({ name: name.slice(0, 60), note: String(note || '').slice(0, 80), lat, lon, kind: ['home', 'work', 'study'].includes(kind) ? kind : 'place' });
    n++;
  }
  return n;
}

// ---- search --------------------------------------------------------------------

const FULL = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;
const PART = /^[A-Z]{1,2}\d[A-Z\d]?\s*\d?[A-Z]?$/i;
const LONDON = '-0.62,51.20,0.42,51.76';

export async function search(q, near, signal) {
  const text = q.trim();
  const low = text.toLowerCase();
  const mine = places.filter((p) => `${p.name} ${p.note || ''}`.toLowerCase().includes(low)).slice(0, 4).map((p) => ({ ...p, mine: true }));
  const jobs = [];
  const full = text.match(FULL);
  if (full) jobs.push(postcode(full[1] + full[2], text.replace(full[0], '').replace(/[,\s]+$/, '').trim(), signal));
  else if (PART.test(text) && text.length >= 3) jobs.push(postcodes(text, signal));
  if (!full && text.length >= 3) jobs.push(photon(text, near, signal));
  const found = (await Promise.allSettled(jobs)).flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  if (!found.length && jobs.length && (await Promise.allSettled(jobs)).every((r) => r.status === 'rejected') && !mine.length) throw new Error('offline');
  const out = [...mine];
  for (const f of found) if (!out.some((o) => o.name === f.name && metres(o.lat, o.lon, f.lat, f.lon) < 90)) out.push(f);
  return out.slice(0, 9);
}

const json = async (u, signal) => { const r = await fetch(u, { signal }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };

async function postcode(pc, rest, signal) {
  const r = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(pc)}`, { signal });
  if (r.status === 404) return [];
  const { result: p } = await r.json();
  return [{ name: rest || p.postcode, note: rest ? p.postcode : [p.admin_ward, p.admin_district].filter(Boolean).join(', '), lat: p.latitude, lon: p.longitude, kind: 'place' }];
}
async function postcodes(q, signal) {
  const d = await json(`https://api.postcodes.io/postcodes?q=${encodeURIComponent(q)}&limit=5`, signal);
  return (d.result || []).map((p) => ({ name: p.postcode, note: [p.admin_ward, p.admin_district].filter(Boolean).join(', '), lat: p.latitude, lon: p.longitude, kind: 'place' }));
}
async function photon(q, near, signal) {
  const at = near ? `&lat=${near.lat.toFixed(3)}&lon=${near.lon.toFixed(3)}` : '&lat=51.507&lon=-0.1';
  const d = await json(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=7&lang=en&bbox=${LONDON}${at}`, signal);
  return (d.features || []).map(({ properties: p, geometry: g }) => {
    const street = [p.housenumber, p.street].filter(Boolean).join(' ');
    const name = p.name || street || p.postcode;
    const note = [p.name && street !== p.name ? street : '', p.district || p.locality || p.city, p.postcode].filter((x) => x && x !== name);
    return { name, note: [...new Set(note)].join(', '), lat: g.coordinates[1], lon: g.coordinates[0], kind: 'place' };
  }).filter((x) => x.name);
}
