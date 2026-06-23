'use strict';
/*
 * Moteur de jeu ImmoGuessr.
 * Flux d'un salon : lobby -> round -> reveal -> (round...) -> end.
 * Une manche affiche une annonce (sans prix), chacun estime le prix, puis
 * révélation + points (proximité) + classement cumulé.
 *
 * Bonus de jouabilité :
 *  - « Pile poil » : estimation à ≤ PILE_POIL_PCT % → gros bonus.
 *  - « Série » : manches gagnées d'affilée → bonus croissant.
 *  - Superlatifs de fin (Sniper, Optimiste, Radin…) calculés sur les stats.
 *  - Pause / passer une manche : pilotés par l'hôte (pauseToggle / skipRound).
 */
const R = require('./rooms');
const listings = require('./listings');

const MAX_POINTS = 5000;
const PILE_POIL_PCT = 5;        // erreur ≤ 5 % = « pile poil »
const PILE_POIL_BONUS = 1000;
const STREAK_STEP = 250;        // bonus par cran de série (dès 2 manches gagnées d'affilée)
const STREAK_BONUS_MAX = 1000;

/* Points selon l'erreur relative : pile = 5000, ±10 % ≈ 2700, ±50 % ≈ 250. */
function scoreGuess(guess, price) {
  if (!Number.isFinite(guess) || guess <= 0) return 0;
  const e = Math.abs(guess - price) / price;
  return Math.round(MAX_POINTS * Math.exp(-6 * e));
}

/* Identité publique d'un joueur (couleur + emoji-avatar). */
function playerView(p) {
  return {
    playerId: p.id, name: p.name,
    color: R.COLORS[p.color] || R.COLORS[0],
    emoji: p.emoji || '👤'
  };
}

function leaderboard(room) {
  return [...room.players.values()]
    .map((p) => ({ ...playerView(p), score: room.scores.get(p.id) || 0 }))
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
  room.streak = new Map();   // playerId -> manches gagnées d'affilée
  room.stats = new Map();    // playerId -> stats cumulées (superlatifs)
  room.lastReveal = null;
  room.paused = false; room.pausedAt = 0;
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
  room.paused = false; room.pausedAt = 0;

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
  if (room.phase !== 'round' || room.paused) return;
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

function statFor(room, id) {
  if (!room.stats.has(id)) {
    room.stats.set(id, { n: 0, sumSigned: 0, bestErr: Infinity, worstErr: -Infinity, maxStreak: 0 });
  }
  return room.stats.get(id);
}

function revealRound(room) {
  const now = Date.now();
  const price = room.current.price;
  room.phase = 'reveal';
  room.revealUntil = now + room.settings.revealTime * 1000;
  room.paused = false; room.pausedAt = 0;

  // 1) Points de base + bonus « pile poil »
  const rows = [...room.players.values()].map((p) => {
    const guess = room.guesses.has(p.id) ? room.guesses.get(p.id) : null;
    const base = guess == null ? 0 : scoreGuess(guess, price);
    const errPct = guess == null ? null : Math.round(Math.abs(guess - price) / price * 100);
    const pilePoil = guess != null && errPct <= PILE_POIL_PCT;
    const roundScore = base + (pilePoil ? PILE_POIL_BONUS : 0);
    return { p, guess, errPct, pilePoil, roundScore };
  });

  // 2) Gagnant(s) de la manche (meilleur score de manche) → séries
  const maxRoundScore = rows.reduce((m, r) => Math.max(m, r.roundScore), 0);

  // 3) Séries + bonus + cumul des scores et des stats
  const results = rows.map((r) => {
    const id = r.p.id;
    const isWinner = r.roundScore > 0 && r.roundScore === maxRoundScore;
    const prev = room.streak.get(id) || 0;
    const streak = isWinner ? prev + 1 : 0;
    room.streak.set(id, streak);
    const streakBonus = streak >= 2 ? Math.min(STREAK_STEP * (streak - 1), STREAK_BONUS_MAX) : 0;
    const points = r.roundScore + streakBonus;
    room.scores.set(id, (room.scores.get(id) || 0) + points);

    if (r.guess != null) {
      const s = statFor(room, id);
      s.n++;
      s.sumSigned += (r.guess - price) / price;
      s.bestErr = Math.min(s.bestErr, r.errPct);
      s.worstErr = Math.max(s.worstErr, r.errPct);
      s.maxStreak = Math.max(s.maxStreak, streak);
    }

    return {
      ...playerView(r.p),
      guess: r.guess, points, errPct: r.errPct,
      pilePoil: r.pilePoil, streak,
      bonus: (r.pilePoil ? PILE_POIL_BONUS : 0) + streakBonus
    };
  }).sort((a, b) => b.points - a.points);

  const payload = {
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
  };
  room.lastReveal = payload;
  R.emitRoom(room, 'round:reveal', payload);
  R.broadcastState(room);
}

function nextRound(room) {
  room.roundIndex++;
  if (room.roundIndex >= room.totalRounds) { endGame(room); return; }
  startRound(room);
}

/* Superlatifs de fin, calculés sur les stats accumulées par joueur. */
function computeAwards(room) {
  const awards = [];
  const entries = [...room.stats.entries()]
    .map(([id, s]) => ({ id, s, p: room.players.get(id) }))
    .filter((e) => e.p && e.s.n > 0);
  if (entries.length === 0) return awards;

  const avg = (e) => e.s.sumSigned / e.s.n;
  const mk = (icon, title, e, detail) => ({ icon, title, ...playerView(e.p), detail });

  // 🎯 Sniper : meilleure estimation unique de la partie
  const sniper = entries.reduce((a, b) => (b.s.bestErr < a.s.bestErr ? b : a));
  awards.push(mk('🎯', 'Sniper', sniper, `meilleur coup à ${sniper.s.bestErr}%`));

  // 🤑 Le plus optimiste : plus forte surestimation moyenne
  const opt = entries.filter((e) => avg(e) > 0.0001).sort((a, b) => avg(b) - avg(a))[0];
  if (opt) awards.push(mk('🤑', 'Le plus optimiste', opt, `+${Math.round(avg(opt) * 100)}% en moyenne`));

  // 🐀 Le radin : plus forte sous-estimation moyenne
  const rad = entries.filter((e) => avg(e) < -0.0001).sort((a, b) => avg(a) - avg(b))[0];
  if (rad) awards.push(mk('🐀', 'Le radin', rad, `${Math.round(avg(rad) * 100)}% en moyenne`));

  // 💥 Complètement à côté : pire estimation unique
  const far = entries.reduce((a, b) => (b.s.worstErr > a.s.worstErr ? b : a));
  awards.push(mk('💥', 'Complètement à côté', far, `pire coup à ${far.s.worstErr}%`));

  // 🔥 Série la plus longue
  const streaker = entries.filter((e) => e.s.maxStreak >= 2).sort((a, b) => b.s.maxStreak - a.s.maxStreak)[0];
  if (streaker) awards.push(mk('🔥', 'Série la plus longue', streaker, `${streaker.s.maxStreak} manches d'affilée`));

  return awards;
}

function endGame(room) {
  room.phase = 'end';
  room.current = null;
  room.paused = false; room.pausedAt = 0;
  R.emitRoom(room, 'game:over', { ranking: leaderboard(room), awards: computeAwards(room) });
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
  room.streak = new Map();
  room.stats = new Map();
  room.lastReveal = null;
  room.paused = false; room.pausedAt = 0;
  R.broadcastState(room);
}

/* ---- Contrôles hôte ---- */

/* Met en pause / reprend (gèle les minuteurs en décalant les échéances). */
function pauseToggle(room) {
  if (room.phase !== 'round' && room.phase !== 'reveal') return;
  const now = Date.now();
  if (room.paused) {
    const delta = now - room.pausedAt;
    room.endsAt += delta;
    room.revealUntil += delta;
    room.paused = false; room.pausedAt = 0;
  } else {
    room.paused = true; room.pausedAt = now;
  }
  R.broadcastState(room);
}

/* Passe la manche en cours (annonce bancale) sans la compter. */
function skipRound(room) {
  if (room.phase !== 'round' && room.phase !== 'reveal') return;
  room.paused = false; room.pausedAt = 0;
  nextRound(room);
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
  if (room.phase === 'reveal' && room.lastReveal) {
    return { ...base, ...room.lastReveal };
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
  endGame, resetToLobby, pauseToggle, skipRound, buildResync, tickRoom
};
