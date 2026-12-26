import * as rules from './game.js';
import { Host, PROTOCOL, randomCode, randomId, signalParam } from './net.js';
import { relayParam } from './relay.js';
import { h, cap, playerCap, listNames, cupScreen, finalScreen, store, keepAwake } from './ui.js';
import qrcode from './vendor/qrcode.mjs';

const SAVE = 'rootbeer-host-v2';
const app = document.getElementById('app');
const dialog = document.getElementById('dialog');

let game = store.get(SAVE);
if (game) game.display ??= true; // saved before phones-only games existed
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
    onResume: broadcast,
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
    if ((msg.protocol ?? 1) !== PROTOCOL) return link.send({ type: 'outdated', protocol: PROTOCOL });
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

  const open = () => dialog.replaceChildren(h('h2', null, 'Edit root beers'), form);
  if (game.display) {
    // Everyone can see this screen, so check before putting the answers on it.
    dialog.replaceChildren(
      h('h2', null, 'Edit root beers'),
      h('p', null, 'This shows which root beer is in which cup. Ask the tasters to look away first.'),
      h('div.row', null, cancel(),
        h('button.primary', { type: 'button', onclick: open }, 'Show the answers')));
  } else {
    open();
  }
  dialog.showModal();
}

// ---------- setup ----------

function setup(previous) {
  const title = h('input', { id: 'title', type: 'text', maxLength: 60, value: previous?.title || 'Root Beer Tasting' });
  const editor = nameList(previous?.beers || ['', '', '', '']);
  const rating = h('input', { type: 'checkbox', checked: previous?.rating || false });
  const display = h('input', { type: 'checkbox', checked: previous?.display || false });
  const error = h('p.error', { role: 'alert' });

  app.replaceChildren(
    h('header.foam', null, h('h1', null, 'Host a tasting')),
    h('form.setup', { onsubmit(e) {
      e.preventDefault();
      const beers = editor.values();
      error.textContent = rules.checkBeers(beers) || '';
      if (error.textContent) return;
      game = rules.newGame({ title: title.value, beers, rating: rating.checked, display: display.checked }, randomCode(), randomId());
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
      h('label.check', null, display, h('span', null, 'Show this screen on a TV', h('small', null, 'Leave this off to run the game from your phone. Everyone sees the results on their own.'))),
      error,
      h('button.primary', null, 'Open the room'))));
}

// ---------- screens ----------

const joinUrl = () => {
  const url = new URL('./', location.href);
  url.search = '';
  if (signalParam) url.searchParams.set('signal', signalParam);
  if (relayParam) url.searchParams.set('relay', relayParam);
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
    : 'Can’t reach the join service. Check this device’s internet connection. Trying again.';
  if (game.phase === 'lobby' && ['localhost', '127.0.0.1', ''].includes(location.hostname)) return 'Phones can’t open this address. Use the published site to play for real.';
  return null;
}

const playerIndex = (p) => game.players.indexOf(p);

function shareButton() {
  const button = h('button.quiet', { type: 'button', async onclick() {
    const url = joinUrl();
    if (navigator.share) return navigator.share({ title: game.title, url }).catch(() => {});
    try {
      await navigator.clipboard.writeText(url);
      button.textContent = 'Link copied';
    } catch {
      button.textContent = url;
    }
  } }, navigator.share ? 'Share the link' : 'Copy the link');
  return button;
}

function lobby() {
  return h('main.lobby', null,
    h('section.join', null,
      qr(),
      h('div', null,
        h('p.big', null, 'Scan to join, or go to'),
        h('p.address', null, siteAddress()),
        h('p.big', null, 'and enter'),
        h('p.code', null, net?.everOpen ? game.code : '····'),
        game.display ? null : shareButton())),
    game.display ? null : h('p.hint', null, 'Keep this page open while people join and play. If you lock this phone or switch apps, even to send the link, the game pauses until you come back.'),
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
      h('h2.huge', null, game.display ? 'Which root beer is in which cup?' : 'Everyone is tasting'),
      h('p.big', null, game.display ? 'Taste each one and match its number to a brand on your phone.' : 'Start the reveal when they’re ready. It shows on every phone.'),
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
  const last = game.revealed === game.beers.length;
  return h('main.reveal', null,
    cupScreen(rules.cupReveal(game)),
    h('footer', null, h('button.primary', { id: 'next', type: 'button', onclick: next }, last ? 'Show the winner' : `Reveal cup ${game.revealed + 1}`)));
}

function finale() {
  return h('main.reveal.winner', null,
    finalScreen(rules.finalResults(game)),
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
      ['lobby', 'done'].includes(game.phase) ? null : h('p.room', null, h('span', null, `Join at ${siteAddress()} `), h('b', null, game.code)),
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
