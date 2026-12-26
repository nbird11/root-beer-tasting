import * as rules from './game.js';
import { Host, randomCode, randomId, signalParam } from './net.js';
import { h, cap, playerCap, ordinal, listNames, store, keepAwake } from './ui.js';
import qrcode from './vendor/qrcode.mjs';

const SAVE = 'rootbeer-host-v2';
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
  if (msg.type === 'sheet' && link.playerId) {
    const ok = rules.saveSheet(game, link.playerId, msg.sheet);
    if (ok) save();
    link.send({ type: 'saved', seq: msg.seq });
    if (ok) render();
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
    body: 'Their answers will be deleted too.',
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

function nameList(names) {
  const list = h('ol.names');
  const values = () => [...list.querySelectorAll('input')].map((i) => i.value);
  const draw = (all) => {
    list.replaceChildren(...all.map((name, i) =>
      h('li', null,
        cap(i + 1, 'cherry'),
        h('input', { type: 'text', value: name, maxLength: 40, placeholder: 'Brand', 'aria-label': `Name of root beer ${i + 1}`, autocomplete: 'off' }),
        all.length > rules.MIN_BEERS && i === all.length - 1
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

function editNames() {
  const editor = nameList(game.beers);
  const error = h('p.error', { role: 'alert' });
  const cancel = () => h('button.quiet', { type: 'button', onclick: () => dialog.close() }, 'Cancel');
  const form = h('form', { onsubmit(e) {
    e.preventDefault();
    const names = editor.values();
    error.textContent = rules.checkBeers(names) || '';
    if (error.textContent) return;
    rules.editBeers(game, names);
    dialog.close();
    commit();
  } },
  editor.el, error,
  h('div.row', null, cancel(), h('button.primary', null, 'Save root beers')));

  dialog.replaceChildren(
    h('h2', null, 'Edit root beers'),
    h('p', null, 'This shows which root beer is in which cup. Ask the tasters to look away first.'),
    h('div.row', null, cancel(),
      h('button.primary', { type: 'button', onclick: () => dialog.replaceChildren(h('h2', null, 'Edit root beers'), form) }, 'Show the answers')));
  dialog.showModal();
}

// ---------- setup ----------

function setup(previous) {
  const title = h('input', { id: 'title', type: 'text', maxLength: 60, value: previous?.title || 'Root Beer Tasting' });
  const editor = nameList(previous?.beers || ['', '', '', '']);
  const rating = h('input', { type: 'checkbox', checked: previous?.rating || false });
  const error = h('p.error', { role: 'alert' });

  app.replaceChildren(
    h('header.foam', null, h('h1', null, 'Host a tasting')),
    h('form.setup', { onsubmit(e) {
      e.preventDefault();
      const beers = editor.values();
      error.textContent = rules.checkBeers(beers) || '';
      if (error.textContent) return;
      game = rules.newGame({ title: title.value, beers, rating: rating.checked }, randomCode(), randomId());
      save();
      openRoom();
      render();
    } },
    h('section', null,
      h('h2', null, 'What’s in each cup?'),
      h('p', null, 'This is the answer key, so fill it in while the tasters aren’t looking. Number the cups to match.'),
      editor.el),
    h('section', null,
      h('h2', null, 'The game'),
      h('label', { htmlFor: 'title' }, 'Name of the tasting'), title,
      h('label.check', null, rating, h('span', null, 'Also rate each root beer to pick a family favorite')),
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
      h('button.primary', { id: 'next', type: 'button', disabled: !game.players.length, onclick: next }, 'Start tasting')));
}

function startReveal() {
  const unfinished = game.players.filter((p) => rules.matchedCount(p) < game.beers.length);
  if (!unfinished.length) return next();
  ask({
    title: 'Reveal with blanks?',
    body: `${listNames(unfinished.map((p) => p.name))} ${unfinished.length === 1 ? 'hasn’t' : 'haven’t'} matched every cup. Answers lock when the reveal starts.`,
    action: 'Start the reveal',
    onConfirm: next,
  });
}

function tasting() {
  const cups = game.beers.length;
  const done = game.players.filter((p) => rules.matchedCount(p) === cups).length;
  return h('main.tasting', null,
    h('div.intro', null,
      h('ul.flight', { 'aria-label': `Cups 1 to ${cups}` }, game.beers.map((_, i) => h('li', null, cap(i + 1, 'cherry')))),
      h('h2.huge', null, 'Which root beer is in which cup?'),
      h('p.big', null, 'Taste each one and match its number to a brand on your phone.'),
      h('p.big', { 'aria-live': 'polite' }, done === game.players.length ? 'Everyone has matched every cup.' : `${done} of ${game.players.length} finished`)),
    h('ul.people', null, game.players.map((p) => {
      const n = rules.matchedCount(p);
      return h(`li${n === cups ? '.in' : ''}${online.has(p.id) ? '' : '.away'}`, null,
        h('div', null, playerCap(p.name, playerIndex(p)), h('span', null, p.name),
          h('small', null, online.has(p.id) ? (n === cups ? 'Finished' : `${n} of ${cups}`) : 'Disconnected')));
    })),
    h('footer', null,
      h('button.quiet', { type: 'button', onclick: editNames }, 'Edit root beers'),
      h('button.primary', { id: 'next', type: 'button', onclick: startReveal }, 'Start the reveal')));
}

function reveal() {
  const cup = game.revealed - 1;
  const answers = rules.cupAnswers(game, cup);
  const right = answers.find((a) => a.right);
  const last = game.revealed === game.beers.length;
  return h('main.reveal', null,
    h('div.pour.enter', null,
      cap(cup + 1, 'cherry'),
      h('div', null,
        h('p.big', null, `Cup ${cup + 1} is`),
        h('h2.giant', null, game.beers[cup]),
        h('p.big', null, right ? `${listNames(right.names)} got it.` : 'Nobody got it.'))),
    h('dl.answers', null, answers.map((a) =>
      h(`div${a.right ? '.right' : ''}`, null,
        h('dt', null, a.brand),
        h('dd', null, h('span.fill', { style: `width:${(a.names.length / game.players.length) * 100}%` }), h('span', null, a.names.join(', ')))))),
    cup > 0 ? h('ol.shelf', null, game.beers.slice(0, cup).map((brand, i) =>
      h('li', null, cap(i + 1, 'amber'), h('span', null, brand)))) : null,
    h('footer', null, h('button.primary', { id: 'next', type: 'button', onclick: next }, last ? 'Show the winner' : `Reveal cup ${cup + 2}`)));
}

function finale() {
  const rows = rules.leaderboard(game);
  const winners = rows.filter((r) => r.place === 1);
  const fav = rules.favorite(game);
  const cups = game.beers.length;
  // Nobody wins a game that nobody scored in.
  const won = winners[0].right > 0;
  return h('main.reveal.winner', null,
    won ? h('div.confetti', { 'aria-hidden': 'true' }, Array.from({ length: 22 }, (_, i) =>
      h('i', { style: `left:${(i * 37) % 100}%;animation-delay:${(i % 11) * 0.16}s;--size:${28 + (i % 4) * 12}px` }, cap('', ['cherry', 'mint', 'amber'][i % 3])))) : null,
    h('div.enter', null,
      h('p.place', null, won ? (winners.length > 1 ? 'It’s a tie' : 'Root beer champion') : 'The root beers win'),
      h('h2.giant', null, won ? listNames(winners.map((w) => w.name)) : 'Nobody matched a cup'),
      won ? h('p.big', null, `${winners[0].right} of ${cups} matched`) : null),
    h('ol.scores', null, rows.map((r) =>
      h('li', null, h('span', null, ordinal(r.place)), playerCap(r.name, game.players.findIndex((p) => p.id === r.id)), h('span.name', null, r.name), h('b', null, `${r.right}/${cups}`)))),
    fav ? h('p.big', null, 'Family favorite: ', h('b', null, listNames(fav.brands)), ` with ${fav.score.toFixed(1)} out of ${rules.MAX_RATING}`) : null,
    h('ol.shelf', null, game.beers.map((brand, i) => h('li', null, cap(i + 1, 'amber'), h('span', null, brand)))),
    h('footer', null, h('button.primary', { type: 'button', onclick: () => ask({
      title: 'Start a new tasting?',
      body: 'These results will be cleared from this screen.',
      action: 'Start new tasting',
      onConfirm: endGame,
    }) }, 'New tasting')));
}

function render() {
  if (!game) return;
  const focused = document.activeElement?.id;
  const screens = { lobby, tasting, reveal, done: finale };
  const scene = `${game.phase}-${game.revealed}`;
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
        body: 'Every answer so far will be deleted.',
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
