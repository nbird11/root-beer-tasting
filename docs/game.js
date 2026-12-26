// Game rules and scoring. No DOM and no network, so it can be tested with `node --test`.

export const MAX_SCORE = 5;
export const DEFAULT_CATEGORIES = ['Flavor', 'Creaminess', 'Fizz', 'Aftertaste'];

const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function newGame({ title, beers, categories, guessing }, code, token) {
  return {
    code,
    token,
    title: clean(title, 60) || 'Root Beer Tasting',
    beers: beers.map((name) => clean(name, 40)),
    categories: categories.map((c) => clean(c, 24)).filter(Boolean),
    guessing: Boolean(guessing),
    phase: 'lobby', // lobby -> tasting -> lastcall -> reveal -> done
    current: 0,
    revealed: 0,
    players: [], // { id, name, ballots: { [beerIndex]: { scores, guess, note } } }
  };
}

export const beerLabel = (game, i) => game.beers[i] || `Root beer #${i + 1}`;

// Guessing only works when every cup has a name to guess.
export const canGuess = (game) =>
  game.guessing && game.beers.length > 1 && game.beers.every(Boolean);

export const guessOptions = (game) =>
  canGuess(game) ? [...new Set(game.beers)].sort((a, b) => a.localeCompare(b)) : [];

/**
 * Add a player, or return the existing one. Someone who lost their saved session can take
 * their seat back by typing the same name, but only while that seat is disconnected.
 */
export function joinGame(game, { id, name }, isOnline = () => false) {
  const known = game.players.find((p) => p.id === id);
  if (known) return { player: known };

  const wanted = clean(name, 16);
  if (!wanted) return { error: 'Type your name to join.' };

  const sameName = game.players.find((p) => p.name.toLowerCase() === wanted.toLowerCase());
  if (sameName) {
    if (isOnline(sameName.id)) return { error: `${sameName.name} is already playing. Try another name.` };
    sameName.id = id;
    return { player: sameName };
  }
  const player = { id, name: wanted, ballots: {} };
  game.players.push(player);
  return { player };
}

/** Record a ballot. Players can still change any root beer that has already been poured. */
export function castBallot(game, playerId, beer, ballot) {
  const player = game.players.find((p) => p.id === playerId);
  if (!player || !['tasting', 'lastcall'].includes(game.phase)) return false;
  if (!Number.isInteger(beer) || beer < 0 || beer > game.current) return false;

  const scores = ballot?.scores;
  const valid =
    Array.isArray(scores) &&
    scores.length === game.categories.length &&
    scores.every((s) => Number.isInteger(s) && s >= 1 && s <= MAX_SCORE);
  if (!valid) return false;

  const guess = guessOptions(game).includes(ballot.guess) ? ballot.guess : '';
  player.ballots[beer] = { scores: [...scores], guess, note: clean(ballot.note, 80) };
  return true;
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
export const ballotScore = (ballot) => mean(ballot.scores);

/** Every root beer with at least one ballot, best first. Exact ties share a place. */
export function results(game) {
  const guessing = canGuess(game);
  const rows = game.beers
    .map((_, beer) => {
      const votes = game.players.filter((p) => p.ballots[beer]).map((p) => ({ name: p.name, ...p.ballots[beer] }));
      if (!votes.length) return null;
      return {
        beer,
        label: beerLabel(game, beer),
        votes: votes.length,
        score: mean(votes.map(ballotScore)),
        byCategory: game.categories.map((_, c) => mean(votes.map((v) => v.scores[c]))),
        notes: votes.filter((v) => v.note).map((v) => ({ name: v.name, text: v.note })),
        guessedBy: guessing ? votes.filter((v) => v.guess === game.beers[beer]).map((v) => v.name) : [],
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a.beer - b.beer);

  rows.forEach((row, i) => {
    const tied = i > 0 && Math.abs(rows[i - 1].score - row.score) < 1e-9;
    row.place = tied ? rows[i - 1].place : i + 1;
  });
  return rows;
}

/** Reveal order: worst place first, with ties revealed together. */
export function revealSteps(game) {
  const steps = new Map();
  for (const row of results(game)) {
    if (!steps.has(row.place)) steps.set(row.place, []);
    steps.get(row.place).push(row);
  }
  return [...steps.values()].reverse();
}

export function awards(game) {
  const crowd = new Map(results(game).map((r) => [r.beer, r.score]));
  const stats = game.players
    .map((p) => {
      const ballots = Object.entries(p.ballots).map(([beer, b]) => ({ beer: Number(beer), ...b }));
      if (!ballots.length) return null;
      return {
        name: p.name,
        right: ballots.filter((b) => b.guess && b.guess === game.beers[b.beer]).length,
        average: mean(ballots.map(ballotScore)),
        distance: mean(ballots.map((b) => Math.abs(ballotScore(b) - crowd.get(b.beer)))),
      };
    })
    .filter(Boolean);

  const list = [];
  const winners = (key, pick) => {
    const best = pick(...stats.map((s) => s[key]));
    return { best, names: stats.filter((s) => Math.abs(s[key] - best) < 1e-9).map((s) => s.name) };
  };
  if (canGuess(game) && stats.length) {
    const { best, names } = winners('right', Math.max);
    if (best > 0) list.push({ title: 'Best guesser', names, detail: `${best} of ${crowd.size} named correctly` });
  }
  if (stats.length > 1) {
    const taste = winners('distance', Math.min);
    if (taste.names.length < stats.length)
      list.push({ title: 'Speaks for the family', names: taste.names, detail: 'Closest to the average scores' });
    const tough = winners('average', Math.min);
    if (tough.names.length < stats.length)
      list.push({ title: 'Toughest critic', names: tough.names, detail: `Gave ${tough.best.toFixed(1)} on average` });
  }
  return list;
}

/** What one phone may know. Names of the root beers stay on the host until the reveal is over. */
export function playerView(game, playerId) {
  const player = game.players.find((p) => p.id === playerId);
  const view = {
    type: 'state',
    code: game.code,
    title: game.title,
    phase: game.phase,
    current: game.current,
    beerCount: game.beers.length,
    categories: game.categories,
    guessOptions: guessOptions(game),
    you: { name: player.name, ballots: player.ballots },
  };
  if (game.phase === 'done') {
    view.results = results(game).map(({ beer, label, place, score }) => ({ beer, label, place, score }));
    if (canGuess(game)) view.answers = game.beers;
  }
  return view;
}

/** Rename or add root beers before the reveal. Guesses already made follow a corrected name. */
export function editBeers(game, names) {
  const next = names.map((name) => clean(name, 40));
  const renamed = new Map();
  game.beers.forEach((old, i) => {
    if (old && next[i] && next[i] !== old && !next.includes(old)) renamed.set(old, next[i]);
  });
  for (const player of game.players)
    for (const ballot of Object.values(player.ballots))
      if (renamed.has(ballot.guess)) ballot.guess = renamed.get(ballot.guess);
  game.beers = next;
}

/** Move the game forward one step. Returns false when there is nowhere to go. */
export function advance(game) {
  switch (game.phase) {
    case 'lobby':
      if (!game.players.length) return false;
      game.phase = 'tasting';
      return true;
    case 'tasting':
      if (game.current < game.beers.length - 1) game.current += 1;
      else game.phase = 'lastcall';
      return true;
    case 'lastcall':
      if (!results(game).length) return false;
      game.revealed = 1;
      game.phase = revealSteps(game).length > 1 ? 'reveal' : 'done';
      return true;
    case 'reveal':
      if (game.revealed < revealSteps(game).length) game.revealed += 1;
      if (game.revealed >= revealSteps(game).length) game.phase = 'done';
      return true;
    default:
      return false;
  }
}
