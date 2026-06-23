'use strict';
/*
 * Moteur de jeu ImmoGuessr.
 * Flux d'un salon : lobby -> round -> reveal -> (round...) -> end.
 * Une manche affiche une annonce (sans prix), chacun estime le prix, puis
 * révélation + points (proximité) + classement cumulé.
 */
const R = require('./rooms');
const listings = require('./listings');

const MAX_POINTS = 5000;

/* Points selon l'erreur relative : pile = 5000, ±10 % ≈ 2700, ±50 % ≈ 250. */
function scoreGuess(guess, price) {
  if (!Number.isFinite(guess) || guess <= 0) return 0;
  const e = Math.abs(guess - price) / price;
  return Math.round(MAX_POINTS * Math.exp(-6 * e));
}

function leaderboard(room) {
  return [...room.players.values()]
    .map((p) => ({
      playerId: p.id, name: p.name,
      color: R.COLORS[p.color] || R.COLORS[0],
      score: room.scores.get(p.id) || 0
    }))
    .sort((a, b) => b.score - a.score);
}

/* ------------------------------------------------------------------ */

function startGame(room) {
  if (listings.count() === 0) {
    return { ok: false, error: "Aucune annonce disponible (pool vide)." };
  }
  room.deck = listings.pick(room.settings.rounds, room.settings.city || null);
  if (room.deck.length === 0) {
    return { ok: false, error: "Aucune annonce pour cette ville." };
  }
  room.totalRounds = room.deck.length; // peut être < rounds si le pool est petit
  room.roundIndex = 0;
  for (const id of room.scores.keys()) room.scores.set(id, 0);
  startRound(room);
  return { ok: true };
}

function startRound(room) {
  const now = Date.now();
  room.phase = 'round';
  room.current = room.deck[room.roundIndex];
  room.guesses = new Map();
  room.endsAt = now + room.settings.guessTime * 1000;

  R.emitRoom(room, 'round:start', {
    index: room.roundIndex,
    total: room.totalRounds,
    endsAt: room.endsAt,
    showDescription: room.settings.showDescription,
    listing: listings.publicView(room.current) // SANS prix
  });
  R.broadcastState(room);
  console.log(`[room ${room.code}] manche ${room.roundIndex + 1}/${room.totalRounds} — ${room.current.city} (${room.current.price} €)`);
}

function handleGuess(room, player, value) {
  if (room.phase !== 'round') return;
  const v = Math.round(Number(value));
  if (!Number.isFinite(v) || v <= 0) return;
  room.guesses.set(player.id, Math.min(v, 100000000)); // garde-fou
  R.sendTo(room, player, 'guess:ok', { value: room.guesses.get(player.id) });
  // signale combien de joueurs ont déjà estimé (sans dévoiler les valeurs)
  R.emitRoom(room, 'round:progress', {
    guessed: room.guesses.size,
    total: room.players.size
  });
}

function revealRound(room) {
  const now = Date.now();
  const price = room.current.price;
  room.phase = 'reveal';
  room.revealUntil = now + room.settings.revealTime * 1000;

  const results = [...room.players.values()].map((p) => {
    const guess = room.guesses.has(p.id) ? room.guesses.get(p.id) : null;
    const points = guess == null ? 0 : scoreGuess(guess, price);
    room.scores.set(p.id, (room.scores.get(p.id) || 0) + points);
    return {
      playerId: p.id, name: p.name,
      color: R.COLORS[p.color] || R.COLORS[0],
      guess, points,
      errPct: guess == null ? null : Math.round((Math.abs(guess - price) / price) * 100)
    };
  }).sort((a, b) => b.points - a.points);

  R.emitRoom(room, 'round:reveal', {
    index: room.roundIndex,
    total: room.totalRounds,
    revealUntil: room.revealUntil,
    price,
    city: room.current.city,
    postalCode: room.current.postalCode,
    lat: room.current.lat,
    lon: room.current.lon,
    sourceUrl: room.current.sourceUrl || '',
    results,
    leaderboard: leaderboard(room),
    last: room.roundIndex + 1 >= room.totalRounds
  });
  R.broadcastState(room);
}

function nextRound(room) {
  room.roundIndex++;
  if (room.roundIndex >= room.totalRounds) { endGame(room); return; }
  startRound(room);
}

function endGame(room) {
  room.phase = 'end';
  room.current = null;
  R.emitRoom(room, 'game:over', { ranking: leaderboard(room) });
  R.broadcastState(room);
  console.log(`[room ${room.code}] partie terminée`);
}

function resetToLobby(room) {
  for (const p of [...room.players.values()]) {
    if (!p.connected) { room.players.delete(p.id); room.scores.delete(p.id); }
  }
  if (room.players.size === 0) { R.destroyRoom(room); return; }
  if (!room.players.has(room.hostId)) room.hostId = [...room.players.keys()][0];
  for (const id of room.scores.keys()) room.scores.set(id, 0);
  room.phase = 'lobby';
  room.deck = [];
  room.current = null;
  room.roundIndex = 0;
  room.guesses = new Map();
  room.totalRounds = 0;
  R.broadcastState(room);
}

/* Reprise après reconnexion pendant une manche ou une révélation. */
function buildResync(room, p) {
  const base = {
    phase: room.phase,
    settings: room.settings,
    index: room.roundIndex,
    total: room.totalRounds,
    leaderboard: leaderboard(room),
    myScore: room.scores.get(p.id) || 0
  };
  if (room.phase === 'round') {
    return {
      ...base,
      endsAt: room.endsAt,
      showDescription: room.settings.showDescription,
      listing: listings.publicView(room.current),
      myGuess: room.guesses.has(p.id) ? room.guesses.get(p.id) : null,
      guessed: room.guesses.size
    };
  }
  if (room.phase === 'reveal') {
    const price = room.current.price;
    const results = [...room.players.values()].map((q) => {
      const guess = room.guesses.has(q.id) ? room.guesses.get(q.id) : null;
      return {
        playerId: q.id, name: q.name,
        color: R.COLORS[q.color] || R.COLORS[0],
        guess, points: guess == null ? 0 : scoreGuess(guess, price),
        errPct: guess == null ? null : Math.round((Math.abs(guess - price) / price) * 100)
      };
    }).sort((a, b) => b.points - a.points);
    return {
      ...base,
      revealUntil: room.revealUntil,
      price, city: room.current.city, postalCode: room.current.postalCode,
      lat: room.current.lat, lon: room.current.lon,
      sourceUrl: room.current.sourceUrl || '',
      results,
      last: room.roundIndex + 1 >= room.totalRounds
    };
  }
  return base;
}

/* Appelé par la boucle de rooms.js (~4×/s). */
function tickRoom(room, now) {
  if (room.phase === 'round') {
    // bascule anticipée si tout le monde a estimé
    const allGuessed = room.players.size > 0 && room.guesses.size >= room.players.size;
    if (now >= room.endsAt || allGuessed) revealRound(room);
  } else if (room.phase === 'reveal') {
    if (now >= room.revealUntil) nextRound(room);
  }
}

module.exports = {
  startGame, startRound, handleGuess, revealRound, nextRound,
  endGame, resetToLobby, buildResync, tickRoom
};
