import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import * as g from '../docs/game.js';

const make = (over = {}) => g.newGame({ title: 'T', beers: ['Mug', 'A&W', 'Barq’s'], rating: true, ...over }, 'BCDF', 't');
const start = (game, ...names) => {
  names.forEach((n) => assert.ok(g.joinGame(game, { id: n, name: n }).player));
  g.advance(game);
  return game;
};
const say = (game, who, matches, ratings) => g.saveSheet(game, who, { matches, ratings });

test('a brand list needs two different names', () => {
  assert.equal(g.checkBeers(['A', 'B']), null);
  assert.match(g.checkBeers(['A']), /two/);
  assert.match(g.checkBeers(['A', ' ']), /root beer 2/);
  assert.match(g.checkBeers(['A', 'a ']), /twice/);
});

test('names are unique, and a disconnected seat can be reclaimed with its answers', () => {
  const game = start(make(), 'Ann');
  say(game, 'Ann', ['Mug', '', '']);
  assert.match(g.joinGame(game, { id: 'x', name: 'ann' }, () => true).error, /already playing/);
  assert.equal(g.joinGame(game, { id: 'x', name: 'ann' }, () => false).player.matches[0], 'Mug');
  assert.equal(game.players.length, 1);
  assert.ok(g.joinGame(game, { id: 'y', name: '  ' }).error);
});

test('sheets are only taken while tasting, and bad answers are blanked', () => {
  const game = make();
  g.joinGame(game, { id: 'Ann', name: 'Ann' });
  assert.equal(say(game, 'Ann', ['Mug']), false);
  g.advance(game);
  assert.equal(say(game, 'Bob', ['Mug']), false);
  assert.equal(g.saveSheet(game, 'Ann', null), false);
  assert.equal(say(game, 'Ann', ['Mug', 'Mug', 'Pepsi', 'A&W'], [5, 9, '3']), true);
  assert.deepEqual(game.players[0].matches, ['Mug', '', '']);
  assert.deepEqual(game.players[0].ratings, [5, 0, 0]);
  g.advance(game);
  assert.equal(say(game, 'Ann', ['Mug', 'A&W', 'Barq’s']), false);
});

test('leaderboard counts correct matches and shares places on ties', () => {
  const game = start(make(), 'Ann', 'Bob', 'Cat', 'Dee');
  say(game, 'Ann', ['Mug', 'Barq’s', 'A&W']);
  say(game, 'Bob', ['Mug', 'A&W', 'Barq’s']);
  say(game, 'Cat', ['Mug', '', '']);
  assert.deepEqual(g.leaderboard(game).map((r) => [r.name, r.right, r.place]), [['Bob', 3, 1], ['Ann', 1, 2], ['Cat', 1, 2], ['Dee', 0, 4]]);
  assert.deepEqual(g.cupAnswers(game, 1).map((a) => [a.brand, a.names, a.right]), [['A&W', ['Bob'], true], ['Barq’s', ['Ann'], false]]);
});

test('phones only learn a cup when it is revealed, and not before the big screen in display mode', () => {
  for (const display of [false, true]) {
    const game = start(make({ display }), 'Ann');
    assert.deepEqual(g.playerView(game, 'Ann').brands, ['A&W', 'Barq’s', 'Mug']);
    assert.equal(g.playerView(game, 'Ann').reveal, undefined);
    g.advance(game);
    g.advance(game);
    const view = g.playerView(game, 'Ann');
    assert.equal(view.final, undefined);
    if (display) assert.equal(view.reveal, undefined);
    else assert.deepEqual([view.reveal.brand, view.reveal.before], ['A&W', ['Mug']]);
    g.advance(game);
    g.advance(game);
    assert.deepEqual(g.playerView(game, 'Ann').final.beers, ['Mug', 'A&W', 'Barq’s']);
    assert.equal(JSON.stringify(g.finalResults(game)).includes('"id"'), false);
  }
});

test('the reveal shows every cup, then finishes', () => {
  const game = start(make(), 'Ann');
  const seen = [];
  while (g.advance(game)) seen.push(`${game.phase}${game.revealed}`);
  assert.deepEqual(seen, ['reveal1', 'reveal2', 'reveal3', 'done3']);
});

test('answers follow a renamed brand, a swap keeps them, and cups can be added or dropped', () => {
  const game = start(make(), 'Ann');
  say(game, 'Ann', ['Mug', 'A&W', 'Barq’s'], [1, 2, 3]);
  g.editBeers(game, ['Mug', 'A and W', 'Barq’s']);
  assert.deepEqual(game.players[0].matches, ['Mug', 'A and W', 'Barq’s']);
  g.editBeers(game, ['A and W', 'Mug', 'Barq’s', 'IBC']);
  assert.deepEqual(game.players[0].matches, ['Mug', 'A and W', 'Barq’s', '']);
  g.editBeers(game, ['A and W', 'Mug']);
  assert.deepEqual(game.players[0].matches, ['Mug', 'A and W']);
  assert.deepEqual(game.players[0].ratings, [1, 2]);
});

test('favorite averages only the ratings given', () => {
  const game = start(make(), 'Ann', 'Bob');
  assert.equal(g.favorite(game), null);
  say(game, 'Ann', [], [4, 5, 0]);
  say(game, 'Bob', [], [4, 1, 0]);
  assert.deepEqual(g.favorite(game), { score: 4, brands: ['Mug'] });
});

test('each page checks every file it loads for updates', async () => {
  const docs = new URL('../docs/', import.meta.url);
  const scripts = (await readdir(docs)).filter((f) => f.endsWith('.js'));
  for (const [page, other] of [['index.html', 'host.js'], ['host.html', 'phone.js']]) {
    const list = (await readFile(new URL(page, docs), 'utf8')).match(/const files = \[(.*)\]/)[1];
    for (const file of [...scripts.filter((f) => f !== other), 'style.css']) assert.ok(list.includes(`'${file}'`), `${page} is missing ${file}`);
  }
});
