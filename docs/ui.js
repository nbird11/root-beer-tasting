// Small DOM helpers shared by both screens.

/** h('button.big', { onclick }, 'Text', child) builds an element. Text is never parsed as HTML. */
export function h(spec, props, ...kids) {
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'style') el.style.cssText = value;
    else if (key in el && key !== 'list') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...kids.flat(9).filter((k) => k != null && k !== false));
  return el;
}

function svg(viewBox, inner, cls) {
  const box = document.createElement('div');
  box.innerHTML = `<svg viewBox="${viewBox}" class="${cls}" aria-hidden="true">${inner}</svg>`;
  return box.firstChild;
}

// Bottle cap: 21 crimps, like a real crown cap.
const CAP_PATH = (() => {
  const points = [];
  for (let i = 0; i < 168; i++) {
    const a = (i / 168) * Math.PI * 2;
    const r = 46.5 + 3 * Math.cos(a * 21);
    points.push(`${(50 + r * Math.cos(a)).toFixed(2)} ${(50 + r * Math.sin(a)).toFixed(2)}`);
  }
  return `M${points.join('L')}Z`;
})();

export function cap(text, tone = 'cherry') {
  return h(`span.cap.tone-${tone}`, null,
    svg('0 0 100 100', `<path class="cap-rim" d="${CAP_PATH}"/><circle class="cap-face" cx="50" cy="50" r="38"/>`, 'cap-art'),
    h('span.cap-text', null, String(text)));
}

const TONES = ['cherry', 'mint', 'amber', 'foam'];
export const playerCap = (name, index) => cap(name.slice(0, 1).toUpperCase(), TONES[index % TONES.length]);

export const mug = () =>
  svg('0 0 40 44',
    '<path class="mug-handle" d="M29 17h4a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4h-4"/>' +
    '<path class="mug-body" d="M5 13h24v24a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z"/>' +
    '<path class="mug-foam" d="M4 16a5 5 0 0 1 2-9 7 7 0 0 1 12-3 6 6 0 0 1 10 4 4.5 4.5 0 0 1 2 8q-3 3-6 0-3 4-7 0-3 3-6 0-3 3-7 0z"/>',
    'mug');

export const ordinal = (n) => {
  const tail = n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th';
  return `${n}${tail}`;
};

export const listNames = (names) => new Intl.ListFormat('en', { type: 'conjunction' }).format(names);

export const store = {
  get(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  },
  remove(key) {
    try { localStorage.removeItem(key); } catch { /* storage is blocked */ }
  },
};

/** Keep the screen on while the game is open, where the browser allows it. */
export function keepAwake() {
  const ask = () => document.visibilityState === 'visible' && navigator.wakeLock?.request('screen').catch(() => {});
  document.addEventListener('visibilitychange', ask);
  document.addEventListener('click', ask, { once: true });
  ask();
}
