import { readFileSync, statSync } from 'node:fs';
const [a, b] = process.argv.slice(2).map((d) => JSON.parse(readFileSync(d + '/network.json')));
const L = (n) => new Map(n.lines.map((l) => [l.id, l]));
const A = L(a), B = L(b);
console.log(':: lines', A.size, B.size, 'gone', [...A.keys()].filter((k) => !B.has(k)).join(), 'new', [...B.keys()].filter((k) => !A.has(k)).join());
console.log(':: stops', a.stops.name.length, b.stops.name.length);
let same = 0, ride = 0, hours = 0, pats = 0; const odd = [];
for (const [k, x] of A) { const y = B.get(k); if (!y) continue; if (x.p.length !== y.p.length) { pats++; odd.push(k); continue; } let r = 0, h = 0; x.p.forEach((p, i) => { const q = y.p[i]; if (JSON.stringify(p.r) !== JSON.stringify(q.r)) r = 1; if (JSON.stringify(p.h) !== JSON.stringify(q.h)) h = 1; }); ride += r; hours += h; if (!r && !h) same++; }
console.log(':: identical', same, 'different run times', ride, 'different hours', hours, 'different shape', pats, odd.slice(0, 20).join());
console.log(':: size', statSync(process.argv[3] + '/network.json').size, statSync(process.argv[3] + '/shapes.json').size);
