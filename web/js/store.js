// Everything personal lives here, in this phone's own storage. Nothing is sent
// anywhere.
const PRE = 'am.';
export function load(key, fallback) {
  try { const v = localStorage.getItem(PRE + key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
}
export function save(key, value) {
  try { localStorage.setItem(PRE + key, JSON.stringify(value)); } catch { /* private mode or full */ }
}
