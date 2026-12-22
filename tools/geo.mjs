// Small geometry helpers shared by the build tools.
export function metres(a, b) {
  const k = Math.cos(((a[0] + b[0]) * Math.PI) / 360);
  return Math.hypot((b[1] - a[1]) * k, b[0] - a[0]) * 111320;
}

// Douglas-Peucker, tolerance in metres.
export function simplify(line, tol) {
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const stack = [[0, line.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let worst = 0, at = -1;
    const k = Math.cos((line[a][0] * Math.PI) / 180);
    const vx = (line[b][1] - line[a][1]) * k, vy = line[b][0] - line[a][0];
    const L = vx * vx + vy * vy;
    for (let i = a + 1; i < b; i++) {
      const wx = (line[i][1] - line[a][1]) * k, wy = line[i][0] - line[a][0];
      const t = L ? Math.min(1, Math.max(0, (wx * vx + wy * vy) / L)) : 0;
      const d = Math.hypot(wx - t * vx, wy - t * vy) * 111320;
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > tol) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return line.filter((_, i) => keep[i]);
}

// Google's encoded polyline format, five decimal places.
export function encodeLine(line) {
  let out = '', py = 0, px = 0;
  const put = (v) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    while (n >= 0x20) { out += String.fromCharCode((0x20 | (n & 0x1f)) + 63); n >>= 5; }
    out += String.fromCharCode(n + 63);
  };
  for (const [lat, lon] of line) {
    const y = Math.round(lat * 1e5), x = Math.round(lon * 1e5);
    put(y - py); put(x - px); py = y; px = x;
  }
  return out;
}
