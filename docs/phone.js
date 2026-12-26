import { MAX_SCORE } from './game.js';
import { Phone, randomId } from './net.js';
import { h, cap, mug, ordinal, store, keepAwake } from './ui.js';

const SEAT = 'rootbeer-seat'; // { code, id, name, outbox }
const app = document.getElementById('app');
const params = new URLSearchParams(location.search);

let seat = store.get(SEAT);
let net = null;
let status = 'connecting';
let view = null; // last state from the host
let beer = 0; // root beer being rated
let editing = false;
let rejoined = false; // just connected, so unsent ratings need sending
let drafts = {}; // unsaved choices, by root beer

const saveSeat = () => store.set(SEAT, seat);

// ---------- connection ----------

function connect() {
  net?.stop();
  status = 'connecting';
  net = new Phone({
    code: seat.code,
    onStatus(s) {
      status = s;
      if (s === 'open') {
        rejoined = true;
        net.send({ type: 'join', id: seat.id, name: seat.name });
      }
      if (view) drawStatus();
      else renderConnecting();
    },
    onMessage: receive,
  });
}

function leave(message) {
  net?.stop();
  net = null;
  view = null;
  drafts = {};
  const { code, name } = seat || {};
  seat = null;
  store.remove(SEAT);
  renderJoin({ code, name, message });
}

function receive(msg) {
  if (msg.type === 'sorry') return leave(msg.error);
  if (msg.type === 'removed') return leave('The host removed you from this game.');
  if (msg.type === 'saved') {
    delete seat.outbox[msg.beer];
    saveSeat();
    return drawStatus();
  }
  if (msg.type !== 'state') return;

  const old = view;
  view = msg;
  if (rejoined) {
    rejoined = false;
    for (const [b, ballot] of Object.entries(seat.outbox)) net.send({ type: 'ballot', beer: Number(b), ballot });
  }
  seat.name = msg.you.name;
  saveSeat();

  const moved = !old || old.phase !== msg.phase || old.current !== msg.current;
  if (moved && msg.phase === 'tasting') {
    beer = msg.current;
    editing = !ballotFor(beer);
  }
  if (moved && msg.phase === 'lastcall') {
    const gap = Array.from({ length: msg.current + 1 }, (_, i) => i).find((i) => !ballotFor(i));
    beer = gap ?? msg.current;
    editing = gap !== undefined;
  }
  const choicesChanged = old && (old.guessOptions.join() !== msg.guessOptions.join() || old.beerCount !== msg.beerCount);
  if (moved || choicesChanged) render();
  else drawStatus();
}

const ballotFor = (b) => seat.outbox[b] || view.you.ballots[b];

// ---------- joining ----------

function renderJoin({ code = '', name = '', message = '' } = {}) {
  const codeInput = h('input.code-input', {
    id: 'code', type: 'text', value: code, maxLength: 4, required: true, autocomplete: 'off', autocapitalize: 'characters', spellcheck: false,
    oninput: () => { codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z]/g, ''); },
  });
  const nameInput = h('input', { id: 'name', type: 'text', value: name, maxLength: 16, required: true, autocomplete: 'given-name' });
  app.replaceChildren(
    h('header.foam', null, h('h1', null, 'Root Beer Tasting')),
    h('form.panel', { onsubmit(e) {
      e.preventDefault();
      if (!nameInput.value.trim()) return nameInput.focus();
      seat = { code: codeInput.value, id: randomId(), name: nameInput.value.trim(), outbox: {} };
      saveSeat();
      connect();
    } },
    message ? h('p.error', { role: 'alert' }, message) : null,
    h('label', { htmlFor: 'code' }, 'Room code'), codeInput,
    h('label', { htmlFor: 'name' }, 'Your name'), nameInput,
    h('button.primary', null, 'Join the tasting')),
    h('p.aside', null, 'Setting up the big screen? ', h('a', { href: `host.html${params.get('signal') ? `?signal=${params.get('signal')}` : ''}` }, 'Host a tasting')));
  (code ? nameInput : codeInput).focus();
}

function renderConnecting() {
  const text = {
    connecting: 'Connecting to the big screen…',
    open: 'Taking your seat…',
    missing: `No game is open with the code ${seat.code}. Check the big screen. This phone keeps trying.`,
    lost: 'Can’t reach the big screen yet. Check that this phone is on the same Wi-Fi. Trying again.',
  }[status];
  app.replaceChildren(
    h('header.foam', null, h('h1', null, 'Root Beer Tasting')),
    h('div.panel', null,
      h('p.big', { role: 'status' }, text),
      h('button.quiet', { type: 'button', onclick: () => leave() }, 'Change code or name')));
}

// ---------- playing ----------

function drawStatus() {
  const bar = document.getElementById('status');
  if (!bar) return;
  const waiting = Object.keys(seat.outbox).length;
  bar.textContent = status === 'open'
    ? ''
    : waiting
      ? 'Reconnecting. Your rating is saved here and will send itself.'
      : 'Reconnecting to the big screen…';
  bar.hidden = !bar.textContent;
  document.querySelectorAll('.tabs button').forEach((b, i) => b.classList.toggle('rated', Boolean(ballotFor(i))));
}

function render() {
  const screens = {
    lobby: () => message(`You’re in, ${view.you.name}`, 'The first root beer is on its way. Keep this page open.'),
    tasting: rate,
    lastcall: rate,
    reveal: () => message('Look at the big screen', 'Ratings are locked and the reveal has started.'),
    done: finished,
  };
  app.replaceChildren(
    h('header.foam', null, h('h1', null, view.title)),
    h('p.notice', { id: 'status', role: 'status', hidden: true }),
    screens[view.phase]());
  drawStatus();
}

const message = (title, text) => h('div.panel', null, h('h2', null, title), h('p.big', null, text));

function rate() {
  const tabs = view.current > 0
    ? h('nav.tabs', { 'aria-label': 'Root beers' }, Array.from({ length: view.current + 1 }, (_, i) =>
      h('button', { type: 'button', 'aria-label': `Root beer ${i + 1}`, 'aria-current': i === beer ? 'true' : null, onclick() {
        beer = i;
        editing = !ballotFor(i);
        render();
      } }, String(i + 1))))
    : null;
  return h('div.panel', null, tabs, editing ? ballotForm() : ballotSummary());
}

function ballotForm() {
  const b = beer;
  const start = drafts[b] || ballotFor(b) || {};
  const draft = (drafts[b] = { scores: [...(start.scores || view.categories.map(() => 0))], guess: start.guess || '', note: start.note || '' });
  const button = h('button.primary', null, ballotFor(b) ? 'Save changes' : 'Send rating');
  const check = () => { button.disabled = draft.scores.some((s) => !s); };

  const form = h('form', { onsubmit(e) {
    e.preventDefault();
    const ballot = { scores: draft.scores, guess: draft.guess, note: draft.note.trim() };
    seat.outbox[b] = ballot;
    saveSeat();
    delete drafts[b];
    net.send({ type: 'ballot', beer: b, ballot });
    editing = false;
    render();
    scrollTo(0, 0);
  } },
  h('div.title', null, cap(b + 1), h('h2', null, `Root beer ${b + 1}`)),
  view.categories.map((name, c) => {
    const row = h('fieldset', null, h('legend', null, name));
    const paint = () => row.querySelectorAll('label').forEach((l, i) => l.classList.toggle('full', i < draft.scores[c]));
    row.append(h('div.mugs', null, Array.from({ length: MAX_SCORE }, (_, i) =>
      h('label', null,
        h('input', { type: 'radio', name: `c${c}`, checked: draft.scores[c] === i + 1, 'aria-label': `${i + 1} out of ${MAX_SCORE}`, onchange() {
          draft.scores[c] = i + 1;
          paint();
          check();
        } }),
        mug()))));
    paint();
    return row;
  }),
  view.guessOptions.length ? [
    h('label', { htmlFor: 'guess' }, 'Which root beer is it?'),
    h('select', { id: 'guess', onchange: (e) => { draft.guess = e.target.value; } },
      h('option', { value: '' }, 'No guess'),
      view.guessOptions.map((o) => h('option', { value: o, selected: o === draft.guess }, o))),
  ] : null,
  h('label', { htmlFor: 'note' }, 'Tasting note (optional, shown at the reveal)'),
  h('input', { id: 'note', type: 'text', maxLength: 80, value: draft.note, autocomplete: 'off', oninput: (e) => { draft.note = e.target.value; } }),
  button);
  check();
  return form;
}

function ballotSummary() {
  const ballot = ballotFor(beer);
  return h('div', null,
    h('div.title', null, cap(beer + 1, 'mint'), h('h2', null, `Root beer ${beer + 1} is rated`)),
    h('dl.summary', null,
      view.categories.map((c, i) => h('div', null, h('dt', null, c), h('dd', null, `${ballot.scores[i]} of ${MAX_SCORE}`))),
      ballot.guess ? h('div', null, h('dt', null, 'Your guess'), h('dd', null, ballot.guess)) : null,
      ballot.note ? h('div', null, h('dt', null, 'Note'), h('dd', null, ballot.note)) : null),
    h('button.quiet', { type: 'button', onclick: () => { editing = true; render(); } }, 'Change rating'),
    h('p', null, view.phase === 'lastcall' ? 'You can change any rating until the reveal starts.' : 'Watch the big screen for the next one.'));
}

function finished() {
  const mine = Object.entries(view.you.ballots).map(([b, ballot]) => ({
    beer: Number(b), ...ballot, total: ballot.scores.reduce((x, y) => x + y, 0) / ballot.scores.length,
  }));
  const top = Math.max(...mine.map((m) => m.total));
  const label = (b) => view.results.find((r) => r.beer === b)?.label;
  const favorites = mine.filter((m) => m.total === top).map((m) => label(m.beer));
  const right = view.answers ? mine.filter((m) => m.guess && m.guess === view.answers[m.beer]).length : null;
  return h('div.panel', null,
    h('h2', null, 'Final results'),
    h('ol.ranking', null, view.results.map((r) =>
      h('li', null, h('span', null, ordinal(r.place)), cap(r.beer + 1, r.place === 1 ? 'cherry' : 'amber'), h('span.name', null, r.label), h('b', null, r.score.toFixed(2))))),
    favorites.length ? h('p.big', null, `Your favorite: ${favorites.join(', ')}`) : null,
    right === null || !mine.length ? null : h('p.big', null, `You named ${right} of ${mine.length} correctly.`),
    h('button.quiet', { type: 'button', onclick: () => leave() }, 'Join another game'));
}

// ---------- start ----------

keepAwake();
const room = (params.get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
if (seat?.code && (!room || room === seat.code)) connect();
else renderJoin({ code: room, name: seat?.name });
