import test from 'node:test';
import assert from 'node:assert/strict';
import * as g from '../docs/game.js';

const make = (over = {}) => g.newGame({ title: 'T', beers: ['A&W', 'Barq’s', 'Mug'], categories: ['Flavor', 'Fizz'], guessing: true, ...over }, 'BCDF', 't');
const join = (game, ...names) => names.forEach((n) => assert.ok(g.joinGame(game, { id: n, name: n }).player));
const vote = (game, who, beer, a, b = a, extra = {}) => g.castBallot(game, who, beer, { scores: [a, b], ...extra });

test('names are unique, and a disconnected seat can be reclaimed with its ratings', () => {
  const game = make();
  join(game, 'Ann');
  g.advance(game);
  vote(game, 'Ann', 0, 5);
  assert.match(g.joinGame(game, { id: 'x', name: 'ann' }, () => true).error, /already playing/);
  assert.equal(g.joinGame(game, { id: 'x', name: 'ann' }, () => false).player.ballots[0].scores[0], 5);
  assert.equal(game.players.length, 1);
  assert.ok(g.joinGame(game, { id: 'y', name: '  ' }).error);
});

test('only valid ballots for poured root beers count', () => {
  const game = make();
  join(game, 'Ann');
  assert.equal(vote(game, 'Ann', 0, 3), false); // lobby
  g.advance(game);
  assert.equal(vote(game, 'Ann', 0, 3), true);
  assert.equal(vote(game, 'Ann', 1, 3), false);
  assert.equal(vote(game, 'Ann', 0, 6), false);
  assert.equal(vote(game, 'Ann', 0, 2.5), false);
  assert.equal(vote(game, 'Bob', 0, 3), false);
  assert.equal(g.castBallot(game, 'Ann', 0, { scores: [3] }), false);
  assert.equal(g.castBallot(game, 'Ann', 0, null), false);
});

test('ranking, ties, unrated root beers and reveal order', () => {
  const game = make({ beers: ['A', 'B', 'C', 'D'] });
  join(game, 'Ann', 'Bob');
  g.advance(game); g.advance(game); g.advance(game);
  vote(game, 'Ann', 0, 4); vote(game, 'Bob', 0, 2);
  vote(game, 'Ann', 1, 3);
  vote(game, 'Ann', 2, 5);
  assert.deepEqual(g.results(game).map((r) => [r.label, r.place]), [['C', 1], ['A', 2], ['B', 2]]);
  assert.deepEqual(g.revealSteps(game).map((s) => s.map((r) => r.label)), [['A', 'B'], ['C']]);
});

test('names stay secret until the reveal is finished', () => {
  const game = make({ guessing: false });
  join(game, 'Ann');
  g.advance(game);
  vote(game, 'Ann', 0, 4);
  assert.doesNotMatch(JSON.stringify(g.playerView(game, 'Ann')), /Barq/);
  g.advance(game); vote(game, 'Ann', 1, 5);
  g.advance(game); g.advance(game); g.advance(game);
  assert.equal(game.phase, 'reveal');
  assert.doesNotMatch(JSON.stringify(g.playerView(game, 'Ann')), /Barq/);
  g.advance(game);
  assert.equal(game.phase, 'done');
  assert.equal(g.playerView(game, 'Ann').results[0].label, 'Barq’s');
});

test('one rated root beer goes straight to done, and none blocks the reveal', () => {
  const game = make({ beers: ['A'], guessing: false });
  join(game, 'Ann');
  g.advance(game); g.advance(game);
  assert.equal(g.advance(game), false);
  vote(game, 'Ann', 0, 4);
  g.advance(game);
  assert.equal(game.phase, 'done');
});

test('guesses score, and follow a corrected name', () => {
  const game = make();
  join(game, 'Ann', 'Bob');
  g.advance(game);
  vote(game, 'Ann', 0, 4, 4, { guess: 'A&W' });
  vote(game, 'Bob', 0, 2, 2, { guess: 'Mug' });
  g.editBeers(game, ['A and W', 'Barq’s', 'Mug']);
  assert.deepEqual(g.results(game)[0].guessedBy, ['Ann']);
  const awards = g.awards(game);
  assert.deepEqual(awards.find((a) => a.title === 'Best guesser').names, ['Ann']);
  assert.deepEqual(awards.find((a) => a.title === 'Toughest critic').names, ['Bob']);
});
