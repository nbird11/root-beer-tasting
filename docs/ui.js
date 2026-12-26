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

const shelf = (brands) => brands.length
  ? h('ol.shelf', null, brands.map((brand, i) => h('li', null, cap(i + 1, 'amber'), h('span', null, brand))))
  : null;

/** One revealed cup: the brand, then who guessed what. `extra` goes under the headline. */
export function cupScreen({ cup, brand, answers, players, before }, extra) {
  const right = answers.find((a) => a.right);
  return [
    h('div.pour.enter', null,
      cap(cup + 1, 'cherry'),
      h('div', null,
        h('p.big', null, `Cup ${cup + 1} is`),
        h('h2.giant', null, brand),
        extra || h('p.big', null, right ? `${listNames(right.names)} got it.` : 'Nobody got it.'))),
    h('dl.answers', null, answers.map((a) =>
      h(`div${a.right ? '.right' : ''}`, null,
        h('dt', null, a.brand),
        h('dd', null, h('span.fill', { style: `width:${(a.names.length / players) * 100}%` }), h('span', null, a.names.join(', ')))))),
    shelf(before),
  ];
}

/** The champion and the full ranking. `extra` goes after the ranking, in place of the answer key. */
export function finalScreen({ rows, favorite, beers }, extra) {
  const winners = rows.filter((r) => r.place === 1);
  const won = winners[0].right > 0; // nobody wins a game that nobody scored in
  return [
    won ? h('div.confetti', { 'aria-hidden': 'true' }, Array.from({ length: 22 }, (_, i) =>
      h('i', { style: `left:${(i * 37) % 100}%;animation-delay:${(i % 11) * 0.16}s;--size:${28 + (i % 4) * 12}px` }, cap('', ['cherry', 'mint', 'amber'][i % 3])))) : null,
    h('div.enter', null,
      h('p.place', null, won ? (winners.length > 1 ? 'It’s a tie' : 'Root beer champion') : 'The root beers win'),
      h('h2.giant', null, won ? listNames(winners.map((w) => w.name)) : 'Nobody matched a cup'),
      won ? h('p.big', null, `${winners[0].right} of ${beers.length} matched`) : null),
    h('ol.scores', null, rows.map((r) =>
      h('li', null, h('span', null, ordinal(r.place)), playerCap(r.name, r.seat), h('span.name', null, r.name), h('b', null, `${r.right}/${beers.length}`)))),
    favorite ? h('p.big', null, 'Family favorite: ', h('b', null, listNames(favorite.brands)), ` with ${favorite.score.toFixed(1)} out of 5`) : null,
    extra || shelf(beers),
  ];
}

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
