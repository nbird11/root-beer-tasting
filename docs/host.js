import * as rules from './game.js';
import { Host, randomCode, randomId, signalParam } from './net.js';
import { h, cap, playerCap, ordinal, listNames, store, keepAwake } from './ui.js';
import qrcode from './vendor/qrcode.mjs';

const SAVE = 'rootbeer-host';
const app = document.getElementById('app');
const dialog = document.getElementById('dialog');

let game = store.get(SAVE);
let net = null;
let netStatus = 'connecting';
let saveFailed = false;
const online = new Map(); // player id -> link

// ---------- game and network ----------

function save() {
  saveFailed = !store.set(SAVE, game);
}

function openRoom() {
  net?.stop();
  online.clear();
  net = new Host({
    code: game.code,
    token: game.token,
    onStatus(status) { netStatus = status; render(); },
    onCodeTaken() {
      // Another family has this code. Safe to swap while nobody has joined.
      if (game.phase !== 'lobby' || game.players.length) return false;
      game.code = randomCode();
      save();
      openRoom();
      return true;
    },
    onMessage: receive,
    onClose(link) {
      if (online.get(link.playerId) === link) {
        online.delete(link.playerId);
        render();
      }
    },
  });
}

function receive(link, msg) {
  if (msg.type === 'join' && typeof msg.id === 'string') {
    const { player, error } = rules.joinGame(game, msg, (id) => online.has(id));
    if (error) return link.send({ type: 'sorry', error });
    const old = online.get(player.id);
    link.playerId = player.id;
    online.set(player.id, link);
    if (old && old !== link) old.close();
    save();
    link.send(rules.playerView(game, player.id));
    render();
  }
  if (msg.type === 'ballot' && link.playerId) {
    const ok = rules.castBallot(game, link.playerId, msg.beer, msg.ballot);
    if (ok) save();
    link.send({ type: 'saved', beer: msg.beer, ok });
    if (ok) {
      link.send(rules.playerView(game, link.playerId));
      render();
    }
  }
}

function broadcast() {
  for (const [id, link] of online) link.send(rules.playerView(game, id));
}

function commit() {
  save();
  broadcast();
  render();
}

function next() {
  if (rules.advance(game)) commit();
}

function removePlayer(player) {
  ask({
    title: `Remove ${player.name}?`,
    body: 'Their ratings will be deleted too.',
    action: 'Remove player',
    onConfirm() {
      game.players = game.players.filter((p) => p !== player);
      const link = online.get(player.id);
      online.delete(player.id);
      link?.send({ type: 'removed' });
      commit();
    },
  });
}

function endGame() {
  net?.stop();
  net = null;
  online.clear();
  store.remove(SAVE);
  const old = game;
  game = null;
  setup(old);
}

// ---------- dialogs ----------

function ask({ title, body, action, onConfirm }) {
  dialog.replaceChildren(
    h('h2', null, title),
    h('p', null, body),
    h('div.row', null,
      h('button.quiet', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      h('button.primary', { type: 'button', onclick: () => { dialog.close(); onConfirm(); } }, action)));
  dialog.showModal();
}

function nameList(names, min = 1) {
  const list = h('ol.names');
  const values = () => [...list.querySelectorAll('input')].map((i) => i.value);
  const draw = (all) => {
    list.replaceChildren(...all.map((name, i) =>
      h('li', null,
        cap(i + 1, 'cherry'),
        h('input', { type: 'text', value: name, maxLength: 40, placeholder: 'Name (optional)', 'aria-label': `Name of root beer ${i + 1}`, autocomplete: 'off' }),
        all.length > min && i === all.length - 1
          ? h('button.quiet', { type: 'button', 'aria-label': `Remove root beer ${i + 1}`, onclick: () => draw(values().slice(0, -1)) }, 'Remove')
          : null)));
  };
  draw(names);
  const add = h('button.quiet', { type: 'button', onclick: () => {
    draw([...values(), '']);
    list.lastChild.querySelector('input').focus();
  } }, 'Add a root beer');
  return { el: h('div', null, list, add), values };
}

const missingNames = 'Guessing needs a name for every root beer. Fill in the blanks, or turn guessing off.';

function editNames() {
  const editor = nameList(game.beers, game.beers.length);
  const error = h('p.error', { role: 'alert' });
  const form = h('form', { onsubmit(e) {
    e.preventDefault();
    const names = editor.values();
    if (game.guessing && names.some((n) => !n.trim())) return void (error.textContent = missingNames);
    rules.editBeers(game, names);
    dialog.close();
    commit();
  } },
  editor.el, error,
  h('div.row', null,
    h('button.quiet', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
    h('button.primary', null, 'Save root beers')));

  dialog.replaceChildren(
    h('h2', null, 'Edit root beers'),
    h('p', null, 'This shows which root beer is in which cup. Ask the tasters to look away first.'),
    h('div.row', null,
      h('button.quiet', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      h('button.primary', { type: 'button', onclick: () => dialog.replaceChildren(h('h2', null, 'Edit root beers'), form) }, 'Show the names')));
  dialog.showModal();
}

// ---------- setup ----------

function setup(previous) {
  const title = h('input', { id: 'title', type: 'text', maxLength: 60, value: previous?.title || 'Root Beer Tasting' });
  const editor = nameList(previous?.beers || ['', '', '', ''], 1);
  const categories = h('input', { id: 'cats', type: 'text', value: (previous?.categories || rules.DEFAULT_CATEGORIES).join(', ') });
  const guessing = h('input', { type: 'checkbox', checked: previous?.guessing || false });
  const error = h('p.error', { role: 'alert' });

  app.replaceChildren(
    h('header.foam', null, h('h1', null, 'Host a tasting')),
    h('form.setup', { onsubmit(e) {
      e.preventDefault();
      const beers = editor.values();
      const cats = [...new Set(categories.value.split(',').map((c) => c.trim()).filter(Boolean))].slice(0, 6);
      if (!cats.length) return void (error.textContent = 'Add at least one thing to rate, such as Flavor.');
      if (guessing.checked && beers.some((b) => !b.trim())) return void (error.textContent = missingNames);
      if (guessing.checked && beers.length < 2) return void (error.textContent = 'Guessing needs at least two root beers.');
      game = rules.newGame({ title: title.value, beers, categories: cats, guessing: guessing.checked }, randomCode(), randomId());
      save();
      openRoom();
      render();
    } },
    h('section', null,
      h('h2', null, 'Root beers'),
      h('p', null, 'Number the cups to match this list. Tasters only see the numbers until the reveal, and you can add names later.'),
      editor.el),
    h('section', null,
      h('h2', null, 'The game'),
      h('label', { htmlFor: 'title' }, 'Name of the tasting'), title,
      h('label', { htmlFor: 'cats' }, 'What to rate, separated by commas'), categories,
      h('label.check', null, guessing, h('span', null, 'Tasters also guess which root beer is in each cup')),
      error,
      h('button.primary', null, 'Open the room'))));
}

// ---------- screens ----------

const joinUrl = () => {
  const url = new URL('./', location.href);
  url.search = '';
  if (signalParam) url.searchParams.set('signal', signalParam);
  url.searchParams.set('room', game.code);
  return url.href;
};
const siteAddress = () => new URL('./', location.href).href.replace(/^https?:\/\//, '').replace(/\/$/, '');

function qr() {
  const code = qrcode(0, 'M');
  code.addData(joinUrl());
  code.make();
  const box = h('div.qr', { role: 'img', 'aria-label': 'QR code to join the game' });
  box.innerHTML = code.createSvgTag({ scalable: true, margin: 2 });
  return box;
}

function notice() {
  if (netStatus === 'unsupported') return 'This browser can’t host the game. Open this page in Chrome, Edge, Safari or Firefox.';
  if (saveFailed) return 'This browser isn’t saving the game, so don’t close or refresh this page.';
  if (netStatus === 'offline') return online.size
    ? 'Can’t reach the join service. Connected phones still work, but new ones can’t join yet. Trying again.'
    : 'Can’t reach the join service. Check this computer’s internet connection. Trying again.';
  if (game.phase === 'lobby' && ['localhost', '127.0.0.1', ''].includes(location.hostname)) return 'Phones can’t open this address. Use the published site to play for real.';
  return null;
}

const playerIndex = (p) => game.players.indexOf(p);

function lobby() {
  return h('main.lobby', null,
    h('section.join', null,
      qr(),
      h('div', null,
        h('p.big', null, 'Scan to join, or go to'),
        h('p.address', null, siteAddress()),
        h('p.big', null, 'and enter'),
        h('p.code', null, net?.everOpen ? game.code : '····'))),
    h('section', null,
      h('h2', null, game.players.length ? `${game.players.length} at the table` : 'Waiting for the first taster'),
      h('ul.people', null, game.players.map((p) =>
        h(`li${online.has(p.id) ? '' : '.away'}`, null,
          h('button', { type: 'button', title: `Remove ${p.name}`, onclick: () => removePlayer(p) },
            playerCap(p.name, playerIndex(p)), h('span', null, p.name)))))),
    h('footer', null,
      h('button.quiet', { type: 'button', onclick: editNames }, 'Edit root beers'),
      h('button.primary', { id: 'next', type: 'button', disabled: !game.players.length, onclick: next }, 'Pour the first root beer')));
}

function tasting() {
  const i = game.current;
  const done = game.players.filter((p) => p.ballots[i]);
  const last = i === game.beers.length - 1;
  return h('main.tasting', null,
    h('div.pour', null,
      cap(i + 1, 'cherry'),
      h('div', null,
        h('p.big', null, `Root beer ${i + 1} of ${game.beers.length}`),
        h('h2.huge', null, 'Take a sip, then rate it on your phone'),
        h('p.big', { 'aria-live': 'polite' }, done.length === game.players.length
          ? 'Everyone’s rating is in.'
          : `${done.length} of ${game.players.length} ratings in`))),
    h('ul.people', null, game.players.map((p) =>
      h(`li${p.ballots[i] ? '.in' : ''}${online.has(p.id) ? '' : '.away'}`, null,
        h('div', null, playerCap(p.name, playerIndex(p)), h('span', null, p.name),
          h('small', null, p.ballots[i] ? 'Rated' : online.has(p.id) ? 'Tasting' : 'Disconnected'))))),
    h('footer', null,
      h('button.quiet', { type: 'button', onclick: editNames }, 'Edit root beers'),
      last ? null : h('button.quiet', { type: 'button', onclick: () => ask({
        title: 'Stop pouring?',
        body: `Root beers ${i + 2} to ${game.beers.length} won’t be tasted or ranked.`,
        action: 'Go to last call',
        onConfirm() { game.phase = 'lastcall'; commit(); },
      }) }, 'Finish early'),
      h('button.primary', { id: 'next', type: 'button', onclick: next }, last ? 'Last call' : `Pour root beer ${i + 2}`)));
}

function lastCall() {
  const missing = game.players
    .map((p) => ({ p, beers: Array.from({ length: game.current + 1 }, (_, i) => i).filter((i) => !p.ballots[i]) }))
    .filter((m) => m.beers.length);
  const ready = rules.results(game).length > 0;
  return h('main.lastcall', null,
    h('div', null,
      h('h2.huge', null, 'Last call'),
      h('p.big', null, 'Take another sip and change any rating on your phone. Ratings lock when the reveal starts.')),
    missing.length
      ? h('ul.missing', null, missing.map(({ p, beers }) =>
        h('li', null, playerCap(p.name, playerIndex(p)), h('span', null, `${p.name} hasn’t rated ${listNames(beers.map((b) => `#${b + 1}`))}`))))
      : h('p.big', null, 'Every rating is in.'),
    h('footer', null,
      h('button.quiet', { type: 'button', onclick: editNames }, 'Edit root beers'),
      h('button.primary', { id: 'next', type: 'button', disabled: !ready, onclick: next }, 'Start the reveal')));
}

const score = (n) => n.toFixed(1);
const total = (n) => n.toFixed(2); // two decimals, so close finishes don't look like ties

function scoreBars(row) {
  return h('dl.bars', null, game.categories.map((c, i) =>
    h('div', null,
      h('dt', null, c),
      h('dd', null,
        h('span.track', null, h('span.fill', { style: `width:${(row.byCategory[i] / rules.MAX_SCORE) * 100}%` })),
        h('b', null, score(row.byCategory[i]))))));
}

function reveal() {
  const steps = rules.revealSteps(game);
  const shown = steps.slice(0, game.revealed);
  const now = shown.at(-1);
  const before = shown.slice(0, -1).reverse().flat();
  const winner = now[0].place === 1;
  const tie = now.length > 1;
  const left = steps.length - game.revealed;

  return h(`main.reveal${winner ? '.winner' : ''}`, null,
    winner ? h('div.confetti', { 'aria-hidden': 'true' }, Array.from({ length: 22 }, (_, i) =>
      h('i', { style: `left:${(i * 37) % 100}%;animation-delay:${(i % 11) * 0.16}s;--size:${28 + (i % 4) * 12}px` }, cap('', ['cherry', 'mint', 'amber'][i % 3])))) : null,
    h('p.place', null, winner ? (tie ? 'Tied for the best root beer' : 'The best root beer') : `${tie ? 'Tied for ' : ''}${ordinal(now[0].place)} place`),
    h('div.stage', null, now.map((row) =>
      h('article', null,
        h('div.pour', null,
          cap(row.beer + 1, 'cherry'),
          h('div', null,
            h('h2.huge', null, row.label),
            h('p.big', null, `${total(row.score)} out of ${rules.MAX_SCORE}`))),
        scoreBars(row),
        row.guessedBy.length ? h('p', null, `Guessed by ${listNames(row.guessedBy)}`) : null,
        row.notes.length ? h('ul.notes', null, row.notes.slice(0, tie ? 2 : 4).map((n) => h('li', null, `“${n.text}” `, h('b', null, n.name)))) : null))),
    game.phase === 'done' ? awardList() : null,
    before.length ? h('ol.shelf', null, before.map((row) =>
      h('li', null, h('span', null, ordinal(row.place)), cap(row.beer + 1, 'amber'), h('span.name', null, row.label), h('b', null, total(row.score))))) : null,
    h('footer', null,
      game.phase === 'done'
        ? h('button.primary', { type: 'button', onclick: () => ask({
          title: 'Start a new tasting?',
          body: 'These results will be cleared from this screen.',
          action: 'Start new tasting',
          onConfirm: endGame,
        }) }, 'New tasting')
        : h('button.primary', { id: 'next', type: 'button', onclick: next },
          left === 1 ? 'Reveal the winner' : `Reveal ${ordinal(steps[game.revealed][0].place)} place`)));
}

function awardList() {
  const list = rules.awards(game);
  return list.length ? h('ul.awards', null, list.map((a) =>
    h('li', null, h('span', null, a.title), h('b', null, listNames(a.names)), h('small', null, a.detail)))) : null;
}

function render() {
  if (!game) return;
  const focused = document.activeElement?.id;
  const screens = { lobby, tasting, lastcall: lastCall, reveal, done: reveal };
  const scene = `${game.phase === 'done' ? 'reveal' : game.phase}-${game.current}-${game.revealed}`;
  // Connection changes during the reveal must not replay its entrance.
  app.classList.toggle('settled', app.dataset.scene === scene);
  app.dataset.scene = scene;
  const message = notice();
  app.replaceChildren(
    h('header.foam', null,
      h('h1', null, game.title),
      game.phase === 'lobby' ? null : h('p.room', null, `Join at ${siteAddress()} `, h('b', null, game.code)),
      game.phase === 'done' ? null : h('button.quiet', { type: 'button', onclick: () => ask({
        title: 'End this tasting?',
        body: 'Every rating so far will be deleted.',
        action: 'End tasting',
        onConfirm: endGame,
      }) }, 'End')),
    message ? h('p.notice', { role: 'status' }, message) : '',
    screens[game.phase]());
  if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
}

keepAwake();
if (game?.code) {
  openRoom();
  render();
} else {
  setup();
}
