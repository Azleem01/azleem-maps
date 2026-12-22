// Drives the live app in Safari's engine and in Chrome, at iPhone size.
import { webkit, chromium, devices } from 'playwright';
import { mkdirSync } from 'node:fs';
mkdirSync('shots', { recursive: true });
const URL_ = 'https://azleem01.github.io/azleem-maps/';
const say = (...a) => console.log('::', ...a);
for (const [name, kind] of [['webkit', webkit], ['chromium', chromium]]) {
  const b = await kind.launch(name === 'chromium' ? { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } : {});
  const c = await b.newContext({ ...devices['iPhone 15 Pro'], ...(name === 'chromium' ? { userAgent: undefined } : {}), locale: 'en-GB', timezoneId: 'Europe/London', geolocation: { latitude: 51.4626, longitude: -0.1145, accuracy: 10 }, permissions: ['geolocation'] });
  const p = await c.newPage(); const errs = [];
  p.on('pageerror', (e) => errs.push('PAGE ' + e.message)); p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
  const shot = (n) => p.screenshot({ path: `shots/${name}-${n}.png` }).catch((e) => say(name, 'no screenshot', e.message.slice(0, 80)));
  const text = (sel = '#view') => p.innerText(sel).then((t) => t.replace(/\s*\n\s*/g, ' | '));
  try {
    const t0 = Date.now(); await p.goto(URL_); await p.waitForSelector('.where'); say(name, 'opened in', Date.now() - t0, 'ms');
    await p.waitForTimeout(6000); await shot('home');
    say(name, 'worker', await p.evaluate(async () => { try { const r = await Promise.race([navigator.serviceWorker.ready, new Promise((_, n) => setTimeout(() => n(new Error('not ready')), 9000))]); const out = [r.active?.state]; for (const k of await caches.keys()) out.push(k + ':' + (await (await caches.open(k)).keys()).length); return out.join(' '); } catch (e) { return e.message; } }));
    await p.click('.where'); await p.fill('.find input', 'Westfield London'); await p.waitForTimeout(4000); say(name, 'search', (await text()).slice(0, 400)); await shot('search');
    await p.click('#view .row >> nth=0'); await p.waitForTimeout(12000); say(name, 'route', (await text()).slice(0, 900)); await shot('route');
    await p.evaluate(() => document.querySelector('.grab').click()); await p.waitForTimeout(700); await shot('route-full'); await p.evaluate(() => { document.getElementById('view').scrollTop = 9999; }); await p.waitForTimeout(300); await shot('route-end'); await p.evaluate(() => document.querySelector('.grab').click());
    const tap = await p.$('.big.tap'); if (!tap) { say(name, 'no bus to board'); } else {
      await tap.click(); await p.waitForTimeout(5000); say(name, 'ride', (await text()).slice(0, 400)); await shot('ride');
      const stops = await p.evaluate(() => JSON.parse(localStorage['am.ride']).stops.map((s) => [s.lat, s.lon, s.name])); let rung = [];
      for (let i = 0; i < stops.length - 1; i++) for (const f of [0, 0.35, 0.7, 0.93]) {
        const [a, o] = [0, 1].map((k) => stops[i][k] + (stops[i + 1][k] - stops[i][k]) * f);
        await c.setGeolocation({ latitude: a, longitude: o, accuracy: 9 }); await p.waitForTimeout(i < stops.length - 5 ? 500 : 4300);
        const up = await p.evaluate(() => !document.getElementById('alarm').hidden);
        if (up) { rung.push([(stops.length - 1 - i - f).toFixed(2) + ' stops before', (await text('#alarm')).slice(0, 90)]); await shot('alarm' + rung.length); await p.click('#alarm .big'); }
      }
      say(name, 'stops on ride', stops.length - 1, 'alarms', JSON.stringify(rung));
    }
    await c.setOffline(true); const q = await c.newPage(); let ok = 'opened offline';
    try { await q.goto(URL_, { timeout: 15000 }); await q.waitForSelector('#view *', { timeout: 8000 }); await q.waitForTimeout(3000); ok += ': ' + (await q.innerText('#view')).replace(/\s*\n\s*/g, ' | ').slice(0, 200); await q.screenshot({ path: `shots/${name}-offline.png` }); } catch (e) { ok = 'offline failed: ' + e.message.slice(0, 120); }
    say(name, ok);
  } catch (e) { say(name, 'STOPPED', e.message.slice(0, 300)); await shot('stopped'); }
  say(name, 'errors', JSON.stringify([...new Set(errs)].slice(0, 12)));
  await b.close();
}
