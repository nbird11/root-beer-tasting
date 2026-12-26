// Game rules and scoring. No DOM and no network, so it can be tested with `node --test`.

export const MAX_RATING = 5;
export const MIN_BEERS = 2;

const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/** Explains what is wrong with a list of brands, or returns null when it can be played. */
export function checkBeers(names) {
  const beers = names.map((n) => clean(n, 40));
  if (beers.length < MIN_BEERS) return 'Add at least two root beers to match.';
  const blank = beers.indexOf('');
  if (blank >= 0) return `Name root beer ${blank + 1}, or remove it.`;
  const repeat = beers.find((b, i) => beers.findIndex((other) => same(other, b)) !== i);
  if (repeat) return `${repeat} is listed twice. Give each cup a different name.`;
  return null;
}

export function newGame({ title, beers, rating, display }, code, token) {
  return {
    code,
    token,
    title: clean(title, 60) || 'Root Beer Tasting',
    beers: beers.map((name) => clean(name, 40)), // cup number order: beers[0] is in cup 1
    rating: Boolean(rating),
    display: Boolean(display), // true when tasters watch the host's screen, such as a TV
    phase: 'lobby', // lobby -> tasting -> reveal -> done
    revealed: 0, // cups revealed so far
    players: [], // { id, name, matches: [brand or ''], ratings: [0 to 5, 0 is none] }
  };
}

const blankSheet = (game) => ({ matches: game.beers.map(() => ''), ratings: game.beers.map(() => 0) });

/**
 * Add a player, or return the existing one. Someone who lost their saved session can take
 * their seat back by typing the same name, but only while that seat is disconnected.
 */
export function joinGame(game, { id, name }, isOnline = () => false) {
  const known = game.players.find((p) => p.id === id);
  if (known) return { player: known };

  const wanted = clean(name, 16);
  if (!wanted) return { error: 'Type your name to join.' };

  const sameName = game.players.find((p) => same(p.name, wanted));
  if (sameName) {
    if (isOnline(sameName.id)) return { error: `${sameName.name} is already playing. Try another name.` };
    sameName.id = id;
    return { player: sameName };
  }
  const player = { id, name: wanted, ...blankSheet(game) };
  game.players.push(player);
  return { player };
}

/** Replace a player's answers. Each brand can be used once; a repeat is left blank. */
export function saveSheet(game, playerId, sheet) {
  const player = game.players.find((p) => p.id === playerId);
  if (!player || game.phase !== 'tasting' || !Array.isArray(sheet?.matches)) return false;
  const used = new Set();
  player.matches = game.beers.map((_, i) => {
    const brand = sheet.matches[i];
    if (!game.beers.includes(brand) || used.has(brand)) return '';
    used.add(brand);
    return brand;
  });
  player.ratings = game.beers.map((_, i) => {
    const n = game.rating ? sheet.ratings?.[i] : 0;
    return Number.isInteger(n) && n >= 1 && n <= MAX_RATING ? n : 0;
  });
  return true;
}

export const matchedCount = (player) => player.matches.filter(Boolean).length;

/** Correct a brand, add a cup or drop the last ones. Answers follow a renamed brand. */
export function editBeers(game, names) {
  const next = names.map((name) => clean(name, 40));
  const renamed = new Map();
  game.beers.forEach((old, i) => {
    // If the old name is still on the list, cups were swapped and the answers already say what people meant.
    if (next[i] && next[i] !== old && !next.includes(old)) renamed.set(old, next[i]);
  });
  for (const player of game.players) {
    const used = new Set();
    player.matches = next.map((_, i) => {
      const brand = renamed.get(player.matches[i]) ?? player.matches[i];
      if (!next.includes(brand) || used.has(brand)) return '';
      used.add(brand);
      return brand;
    });
    player.ratings = next.map((_, i) => player.ratings[i] || 0);
  }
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
      game.phase = 'reveal';
      game.revealed = 1;
      return true;
    case 'reveal':
      if (game.revealed < game.beers.length) game.revealed += 1;
      else game.phase = 'done';
      return true;
    default:
      return false;
  }
}

/** Who said what about one cup, most popular answer first. People who left it blank are not listed. */
export function cupAnswers(game, cup) {
  const groups = new Map();
  for (const p of game.players) {
    const brand = p.matches[cup];
    if (brand) groups.set(brand, [...(groups.get(brand) || []), p.name]);
  }
  return [...groups]
    .map(([brand, names]) => ({ brand, names, right: brand === game.beers[cup] }))
    .sort((a, b) => b.right - a.right || b.names.length - a.names.length || a.brand.localeCompare(b.brand));
}

/** Tasters by number of correct matches. Ties share a place. */
export function leaderboard(game) {
  const rows = game.players
    .map((p) => ({ id: p.id, name: p.name, right: p.matches.filter((m, i) => m === game.beers[i]).length }))
    .sort((a, b) => b.right - a.right || a.name.localeCompare(b.name));
  rows.forEach((row, i) => {
    row.place = i > 0 && rows[i - 1].right === row.right ? rows[i - 1].place : i + 1;
  });
  return rows;
}

/** Best-rated root beers, or null when nobody rated anything. */
export function favorite(game) {
  const rated = game.beers
    .map((brand, i) => {
      const marks = game.players.map((p) => p.ratings[i]).filter(Boolean);
      return marks.length ? { brand, score: marks.reduce((a, b) => a + b, 0) / marks.length } : null;
    })
    .filter(Boolean);
  if (!game.rating || !rated.length) return null;
  const score = Math.max(...rated.map((r) => r.score));
  return { score, brands: rated.filter((r) => r.score === score).map((r) => r.brand) };
}

/** The cup being revealed, plus the ones before it. */
export function cupReveal(game) {
  const cup = game.revealed - 1;
  return {
    cup,
    brand: game.beers[cup],
    answers: cupAnswers(game, cup),
    players: game.players.length,
    before: game.beers.slice(0, cup),
  };
}

/** Everything the final screen shows. `seat` is the join order, which picks a player's cap color. */
export function finalResults(game) {
  return {
    rows: leaderboard(game).map(({ id, ...row }) => ({ ...row, seat: game.players.findIndex((p) => p.id === id) })),
    favorite: favorite(game),
    beers: game.beers,
  };
}

/** What one phone may know. A cup's brand stays on the host until that cup is revealed. */
export function playerView(game, playerId) {
  const player = game.players.find((p) => p.id === playerId);
  const view = {
    type: 'state',
    title: game.title,
    phase: game.phase,
    cups: game.beers.length,
    brands: [...game.beers].sort((a, b) => a.localeCompare(b)),
    rating: game.rating,
    display: game.display,
    revealed: game.revealed,
    you: { name: player.name, matches: player.matches, ratings: player.ratings },
  };
  // With a big screen, phones stay quiet so nobody gets ahead of it.
  if (game.phase === 'reveal' && !game.display) view.reveal = cupReveal(game);
  if (game.phase === 'done') view.final = finalResults(game);
  return view;
}
