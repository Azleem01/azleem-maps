// The stop alarm. In the iPhone app the phone itself watches the stops and
// rings, even when locked. In a browser this page does it, so it holds the
// screen awake and keeps an audio channel open while you ride.

const native = () => window.webkit?.messageHandlers?.azleem;
export const isNative = () => !!native();

let player = null, awake = null, ringUrl = null, hushUrl = null, buzzing = false;

// Two seconds of a two-note ring, written straight into a WAV file: loud,
// mid-pitched and uneven enough to cut through a bus engine.
function tone(kind) {
  const rate = 22050, len = kind === 'ring' ? 2 : 4;
  const n = rate * len, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const put = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  put(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); put(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); put(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    let s;
    if (kind === 'ring') {
      const beat = t % 1, on = beat < 0.62, step = Math.floor(beat / 0.155) % 2;
      const f = step ? 1318.5 : 988;
      const e = on ? Math.min(1, (beat % 0.155) / 0.006) * Math.min(1, (0.155 - (beat % 0.155)) / 0.02) : 0;
      s = e * (0.62 * Math.sin(2 * Math.PI * f * t) + 0.26 * Math.sin(4 * Math.PI * f * t) + 0.16 * Math.sin(6 * Math.PI * f * t));
    } else s = 0.0006 * Math.sin(2 * Math.PI * 60 * t); // inaudible, but keeps the channel open
    v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 32000, true);
  }
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

// Must be called from a tap, or iOS will refuse to play anything later.
export function arm(trip) {
  if (native()) { native().postMessage({ type: 'start', ...trip }); return; }
  ringUrl ||= tone('ring'); hushUrl ||= tone('hush');
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* older iOS */ }
  player ||= new Audio();
  player.loop = true; player.src = hushUrl; player.play().catch(() => {});
  holdScreen();
}
export function update(trip) {
  if (native()) { native().postMessage({ type: 'update', ...trip }); return; }
  if ('mediaSession' in navigator && window.MediaMetadata) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: trip.title, artist: trip.line, album: 'Azleem Maps' });
  }
}
export function ring(info) {
  buzzing = true;
  if (native()) { native().postMessage({ type: 'ring', ...info }); return; }
  if (!player) return;
  player.src = ringUrl; player.loop = true; player.volume = 1; player.play().catch(() => {});
  navigator.vibrate?.([500, 200, 500, 200, 500]);
}
export function hush() {
  buzzing = false;
  if (native()) { native().postMessage({ type: 'hush' }); return; }
  if (player && hushUrl) { player.src = hushUrl; player.play().catch(() => {}); }
}
export function disarm() {
  buzzing = false;
  if (native()) { native().postMessage({ type: 'stop' }); return; }
  if (player) { player.pause(); player.removeAttribute('src'); player.load(); }
  awake?.release?.().catch(() => {}); awake = null;
}
export const ringing = () => buzzing;

async function holdScreen() {
  try { awake = await navigator.wakeLock?.request('screen'); } catch { awake = null; }
}
// iOS drops the lock whenever the page is hidden. Take it back on return.
export function wake() { if (player?.src && !native()) holdScreen(); }
