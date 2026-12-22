(async () => {
  const log = (...a) => webkit.messageHandlers.azleem.postMessage({ type: 'log', text: a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const text = (id = 'view') => document.getElementById(id).innerText.replace(/\s*\n\s*/g, ' | ').slice(0, 700);
  addEventListener('error', (e) => log('page error', e.message)); addEventListener('unhandledrejection', (e) => log('page rejection', String(e.reason)));
  try {
    log('size', innerWidth, innerHeight, 'safe top', getComputedStyle(document.documentElement).getPropertyValue('--safe-t'), 'webgl2', !!document.createElement('canvas').getContext('webgl2'));
    localStorage['am.places'] = JSON.stringify([['Home', 'Brixton Road', 51.4712, -0.1127, 'home'], ['Museums', 'South Kensington', 51.4966, -0.1764, 'study'], ['Westfield', 'Shepherd’s Bush', 51.5074, -0.2214, 'place'], ['King’s Cross', 'Station', 51.5308, -0.1238, 'place']].map(([name, note, lat, lon, kind], i) => ({ id: 'p' + i, name, note, lat, lon, kind, uses: [] })));
    if (!sessionStorage.again) { sessionStorage.again = 1; location.reload(); return; }
    await wait(14000); log('HOME', text());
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
