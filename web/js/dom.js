// A few lines instead of a framework.
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(3)) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

const DRAW = {
  home: 'M3.5 11.2 12 4l8.500 7.200M6 9.300V20h12V9.300',
  study: 'M2.500 9.200 12 4.500l9.500 4.700L12 14 2.500 9.200ZM6.500 11.400v5c0 1.300 2.500 2.600 5.500 2.600s5.500-1.300 5.500-2.600v-5',
  work: 'M4 8.500h16V19H4zM9 8.500V5h6v3.500',
  place: 'M12 21s6.500-6 6.500-11.200A6.500 6.500 0 0 0 5.500 9.800C5.500 15 12 21 12 21ZM12 12a2.200 2.200 0 1 0 0-4.400 2.200 2.200 0 0 0 0 4.400Z',
  stop: 'M7 21V3.500M7 4.500h10.500v8H7',
  recent: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM12 7.500V12l3 2',
  search: 'M11 17.500a6.500 6.500 0 1 0 0-13 6.500 6.500 0 0 0 0 13ZM15.800 15.800 20 20',
  close: 'M6 6l12 12M18 6 6 18',
  back: 'M14.500 5l-7 7 7 7',
  here: 'M20.500 3.500 3.500 10.800l7 2.700 2.700 7 7.300-17Z',
  bell: 'M5 17h14l-1.600-2.300V11a5.400 5.400 0 0 0-10.800 0v3.700L5 17ZM10 20h4',
  set: 'M4 7.500h9M18 7.500h2M4 16.500h2M11 16.500h9M15.500 10a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5ZM8.500 19a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z',
  swap: 'M8 4v15M8 19l-3.500-3.500M8 19l3.500-3.500M16 20V5M16 5l-3.500 3.500M16 5l3.500 3.500',
  trash: 'M5 7h14M9.500 7V4.500h5V7M7 7l1 13h8l1-13',
  up: 'M12 19V5M6 11l6-6 6 6',
};
export function icon(name, label) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'i');
  if (label) { s.setAttribute('role', 'img'); s.setAttribute('aria-label', label); } else s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', DRAW[name]);
  s.append(p);
  return s;
}

export const plate = (line, extra = '') =>
  h('span', { class: `plate ${extra} ${line.night ? 'night' : ''} ${line.name.length > 3 ? 'long' : ''}` }, line.name);

const HM = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/London' });
const DM = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/London' });
export const clock = (ms) => HM.format(new Date(ms));
export const date = (ms) => DM.format(new Date(ms));
export const mins = (secs) => Math.max(1, Math.round(secs / 60));
export const span = (secs) => {
  const m = mins(secs);
  return m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} hr ${m % 60}` : `${m / 60} hr`;
};
export const money = (p) => (p ? `£${(p / 100).toFixed(2)}` : 'Free');
export const stopName = (s) => (s.letter ? `${s.name}, stop ${s.letter}` : s.name);
// Stop names can be two places long. Rows only have room for the first.
export const short = (name) => (name.length > 25 && name.includes(' / ') ? name.split(' / ')[0] : name);
export const list = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} or ${a[a.length - 1]}`);
