import { MAX_RATING } from './game.js';
import { Phone, PROTOCOL, randomId } from './net.js';
import { h, cap, mug, ordinal, cupScreen, finalScreen, store, keepAwake } from './ui.js';

const SEAT = 'rootbeer-seat-v2'; // { code, id, name, unsent: { seq, sheet } or null }
const app = document.getElementById('app');
const params = new URLSearchParams(location.search);

let seat = store.get(SEAT);
let net = null;
let status = 'connecting';
let problem = null; // why the last attempt failed, shown until one works
let view = null; // last state from the host
let sheet = null; // this player's answers: { matches, ratings }
let seq = 0;

const saveSeat = () => store.set(SEAT, seat);

// ---------- connection ----------

function connect() {
  net?.stop();
  status = 'connecting';
  problem = null;
  net = new Phone({
    code: seat.code,
    onStatus(s) {
      status = s;
      if (s === 'open') problem = null;
      else if (s !== 'connecting') problem = s;
      if (s === 'open') {
        net.send({ type: 'join', id: seat.id, name: seat.name, protocol: PROTOCOL });
        // Send anything changed while disconnected.
        if (seat.unsent) net.send({ type: 'sheet', ...seat.unsent });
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
  sheet = null;
  const { code, name } = seat || {};
  seat = null;
  store.remove(SEAT);
  renderJoin({ code, name, message });
}

function receive(msg) {
  if (msg.type === 'sorry') return leave(msg.error);
  if (msg.type === 'outdated') {
    return leave(msg.protocol > PROTOCOL ? 'This page is out of date. Refresh it, then join again.' : 'The host’s page is out of date. Ask them to refresh it, then join again.');
  }
  if (msg.type === 'removed') return leave('The host removed you from this game.');
  if (msg.type === 'saved') {
    if (seat.unsent?.seq === msg.seq) {
      seat.unsent = null;
      saveSeat();
    }
    return drawStatus();
  }
  if (msg.type !== 'state') return;

  const layout = (v) => v && JSON.stringify([v.phase, v.revealed, v.cups, v.brands, v.rating]);
  const changed = layout(view) !== layout(msg);
  view = msg;
  seat.name = msg.you.name;
  saveSeat();
  // The host's copy wins unless this phone has newer answers on the way.
  if (changed || !seat.unsent) sheet = structuredClone(seat.unsent?.sheet || { matches: msg.you.matches, ratings: msg.you.ratings });
  if (changed) render();
  else drawStatus();
}

function saveSheet() {
  seq = Math.max(seq, seat.unsent?.seq || 0) + 1;
  seat.unsent = { seq, sheet: structuredClone(sheet) };
  saveSeat();
  net.send({ type: 'sheet', ...seat.unsent });
  drawStatus();
}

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
      seat = { code: codeInput.value, id: randomId(), name: nameInput.value.trim(), unsent: null };
      saveSeat();
      connect();
    } },
    message ? h('p.error', { role: 'alert' }, message) : null,
    h('label', { htmlFor: 'code' }, 'Room code'), codeInput,
    h('label', { htmlFor: 'name' }, 'Your name'), nameInput,
    h('button.primary', null, 'Join the tasting')),
    h('p.aside', null, 'Running the game? ', h('a', { href: `host.html${params.get('signal') ? `?signal=${params.get('signal')}` : ''}` }, 'Host a tasting')));
  (code ? nameInput : codeInput).focus();
}

const PROBLEMS = {
  offline: 'This phone can’t reach the join service. Check its internet connection.',
  missing: () => `No game is open with the code ${seat.code}. Check the code, and ask the host to keep their game page open.`,
  asleep: 'The host isn’t answering. Ask them to unlock their device and go back to the game page.',
  blocked: 'Found the host, but this network won’t let the two devices connect. Put both on the same Wi-Fi, not a guest network, and turn off any VPN.',
  lost: 'Lost the connection to the host. Ask them to keep their game page open.',
};
const explain = () => {
  const text = PROBLEMS[problem];
  return `${typeof text === 'function' ? text() : text} Trying again.`;
};

function renderConnecting() {
  const text = problem ? explain() : status === 'open' ? 'Taking your seat…' : 'Connecting to the host…';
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
  bar.textContent = status === 'open' ? '' : seat.unsent
    ? 'Reconnecting. Your answers are saved here and will send themselves.'
    : problem ? explain() : 'Reconnecting to the host…';
  bar.hidden = !bar.textContent;
}

function render() {
  const screens = {
    lobby: () => message(`You’re in, ${view.you.name}`, 'The tasting is about to start. Keep this page open.'),
    tasting: matching,
    reveal: () => view.reveal ? revealed() : message('Look at the big screen', 'Answers are locked and the reveal has started.'),
    done: finished,
  };
  app.replaceChildren(
    h('header.foam', null, h('h1', null, view.title)),
    h('p.notice', { id: 'status', role: 'status', hidden: true }),
    screens[view.phase]());
  drawStatus();
}

const message = (title, text) => h('div.panel', null, h('h2', null, title), h('p.big', null, text));

function matching() {
  const progress = h('p.progress', { role: 'status' });
  const selects = Array.from({ length: view.cups }, (_, cup) =>
    h('select', { 'aria-label': `Brand in cup ${cup + 1}`, onchange(e) {
      const brand = e.target.value;
      // Each brand is in one cup, so picking it here takes it away from anywhere else.
      const other = brand ? sheet.matches.indexOf(brand) : -1;
      if (other >= 0) sheet.matches[other] = '';
      sheet.matches[cup] = brand;
      saveSheet();
      paint(other >= 0 && other !== cup ? `Moved ${brand} from cup ${other + 1}. ` : '');
    } }));

  function paint(note = '') {
    selects.forEach((select, cup) => {
      const mine = sheet.matches[cup];
      select.replaceChildren(
        h('option', { value: '' }, 'Pick a brand'),
        ...view.brands.map((b) => {
          const at = sheet.matches.indexOf(b);
          return h('option', { value: b }, at >= 0 && at !== cup ? `${b} (now in cup ${at + 1})` : b);
        }));
      select.value = mine;
      select.closest('li')?.classList.toggle('matched', Boolean(mine));
    });
    const left = sheet.matches.filter((m) => !m).length;
    progress.textContent = note + (left
      ? `${left} ${left === 1 ? 'cup' : 'cups'} left to match.`
      : 'Every cup is matched. You can still change your answers until the reveal.');
  }

  const el = h('div.panel', null,
    h('h2', null, 'What’s in each cup?'),
    h('p', null, 'Your answers save as you pick them.'),
    h('ol.sheet', null, selects.map((select, cup) =>
      h('li', null, cap(cup + 1), h('div', null, select, view.rating ? ratingRow(cup) : null)))),
    progress);
  paint();
  return el;
}

function ratingRow(cup) {
  const row = h('div.mugs', { role: 'radiogroup', 'aria-label': `Rating for cup ${cup + 1}` });
  const paint = () => row.querySelectorAll('label').forEach((l, i) => l.classList.toggle('full', i < sheet.ratings[cup]));
  row.append(...Array.from({ length: MAX_RATING }, (_, i) =>
    h('label', null,
      h('input', { type: 'radio', name: `cup${cup}`, checked: sheet.ratings[cup] === i + 1, 'aria-label': `${i + 1} out of ${MAX_RATING}`, onchange() {
        sheet.ratings[cup] = i + 1;
        paint();
        saveSheet();
      } }),
      mug())));
  paint();
  return row;
}

function revealed() {
  const { cup, brand } = view.reveal;
  const mine = view.you.matches[cup];
  const verdict = h(`p.big.verdict${mine === brand ? '.right' : ''}`, null,
    mine === brand ? 'You got it' : mine ? `You said ${mine}` : 'You left it blank');
  return h('div.panel.reveal', null, cupScreen(view.reveal, verdict));
}

function finished() {
  const { name, matches } = view.you;
  const me = view.final.rows.find((r) => r.name === name);
  const tied = view.final.rows.filter((r) => r.place === me.place).length > 1;
  const answers = h('section', null,
    h('h2', null, `You${tied ? ' tied for' : ' came'} ${ordinal(me.place)}`),
    h('ol.ranking', null, view.final.beers.map((brand, i) => {
      const ok = matches[i] === brand;
      return h('li', null, cap(i + 1, ok ? 'mint' : 'cherry'),
        h('div', null, h('b', null, brand), h('p', null, ok ? 'You got it' : matches[i] ? `You said ${matches[i]}` : 'You left it blank')));
    })));
  return h('div.panel.reveal.winner', null,
    finalScreen(view.final, answers),
    h('button.quiet', { type: 'button', onclick: () => leave() }, 'Join another game'));
}

// ---------- start ----------

keepAwake();
const room = (params.get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
if (seat?.code && (!room || room === seat.code)) connect();
else renderJoin({ code: room, name: seat?.name });
