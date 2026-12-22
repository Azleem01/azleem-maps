// Keeps the app and London's bus map on the phone, so it opens without signal.
// The publish step replaces VERSION, so each release is fetched whole and swapped
// in at once: old code never meets new data.
const VERSION = 'dev';
const FILES = ['./', 'app.css', 'manifest.webmanifest', 'fonts/cabin.woff2', 'fonts/cabin-map-medium.woff2', 'fonts/cabin-map-bold.woff2',
  'js/main.js', 'js/dom.js', 'js/store.js', 'js/places.js', 'js/map.js', 'js/alarm.js', 'js/worker.js', 'js/planner.js', 'js/engine.js', 'js/tfl.js',
  'vendor/maplibre-gl.mjs', 'vendor/maplibre-gl-worker.mjs', 'icons/icon-180.png', 'data/network.json', 'data/shapes.json'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open('app-' + VERSION);
    await c.addAll(FILES.map((u) => new Request(u, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== 'tiles' && k !== 'app-' + VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const { request: r } = e;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin === location.origin) e.respondWith(own(r));
  else if (u.hostname === 'tiles.openfreemap.org') e.respondWith(tile(r));
});

async function own(r) {
  const c = await caches.open('app-' + VERSION);
  const page = r.mode === 'navigate';
  return (await c.match(page ? './' : r, { ignoreSearch: true })) || fetch(r);
}

// Keep the last few hundred map tiles, so usual journeys draw without signal.
async function tile(r) {
  const c = await caches.open('tiles');
  const have = await c.match(r);
  if (have && /\.pbf$/.test(new URL(r.url).pathname)) return have;
  try {
    const got = await fetch(r);
    if (got.ok) {
      await c.put(r, got.clone());
      if (Math.random() < 0.04) { const keys = await c.keys(); for (const k of keys.slice(0, Math.max(0, keys.length - 500))) await c.delete(k); }
    }
    return got;
  } catch (err) { if (have) return have; throw err; }
}
