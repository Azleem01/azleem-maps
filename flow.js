(async () => {
  const T = () => new Date().toISOString().slice(11, 19);
  const log = (...a) => webkit.messageHandlers.azleem.postMessage({ type: 'log', text: T() + ' ' + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const text = (id = 'view') => document.getElementById(id).innerText.replace(/\s*\n\s*/g, ' | ').slice(0, 700);
  addEventListener('error', (e) => log('page error', e.message)); addEventListener('unhandledrejection', (e) => log('page rejection', String(e.reason)));
  try {
    log('size', innerWidth, innerHeight, 'safe top', getComputedStyle(document.documentElement).getPropertyValue('--safe-t'), 'webgl2', !!document.createElement('canvas').getContext('webgl2'));
    localStorage['am.places'] = JSON.stringify([['Home', 'Brixton Road', 51.4712, -0.1127, 'home'], ['Museums', 'South Kensington', 51.4966, -0.1764, 'study'], ['Westfield', 'Shepherd’s Bush', 51.5074, -0.2214, 'place'], ['King’s Cross', 'Station', 51.5308, -0.1238, 'place']].map(([name, note, lat, lon, kind], i) => ({ id: 'p' + i, name, note, lat, lon, kind, uses: [] })));
    if (!sessionStorage.again) { sessionStorage.again = 1; location.reload(); return; }
    for (const [n, u] of [['own', 'manifest.webmanifest'], ['tfl', 'https://api.tfl.gov.uk/StopPoint/490009531W/Arrivals'], ['tiles', 'https://tiles.openfreemap.org/planet'], ['osrm', 'https://routing.openstreetmap.de/routed-foot/table/v1/foot/-0.1145,51.4626;-0.1154,51.462?sources=0&annotations=duration'], ['photon', 'https://photon.komoot.io/api/?q=Brixton&limit=1'], ['postcodes', 'https://api.postcodes.io/postcodes/SW98HE']]) {
      const t = performance.now();
      fetch(u, { signal: AbortSignal.timeout(20000), cache: 'no-store' }).then(async (r) => log('net', n, r.status, (await r.text()).length + 'B', Math.round(performance.now() - t) + 'ms'), (e) => log('net', n, 'FAILED', e.name, e.message, Math.round(performance.now() - t) + 'ms'));
    }
    await wait(16000); log('HOME', text());
    await wait(9000);
    [...document.querySelectorAll('#view .row')].find((r) => /Westfield/.test(r.innerText)).click(); await wait(14000); log('ROUTE', text());
    await wait(9000);
    const b = document.querySelector('.big.tap'); if (!b) { log('NOBUS'); return; }
    b.click(); await wait(6000); log('RIDE', text());
    log('STOPS', JSON.parse(localStorage['am.ride']).stops.map((s) => [s.lat, s.lon]));
    log('worker', await Promise.race([navigator.serviceWorker ? navigator.serviceWorker.ready.then(async (r) => [r.active?.state, await caches.keys()]) : 'none', wait(4000).then(() => 'not ready')]));
    for (;;) { await wait(5000); const r = JSON.parse(localStorage['am.ride'] || 'null'); log('state', document.visibilityState, 'to go', r?.toGo, 'rang', r?.rang, 'alarm', !document.getElementById('alarm').hidden); }
  } catch (e) { log('FLOW ERROR', e.message, e.stack || ''); }
})();
0;
