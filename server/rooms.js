'use strict';
/*
 * Gestion des salons : création/code, lobby, rejoin par token, transfert
 * d'hôte, nettoyage des salons vides, diffusion d'état, boucle serveur.
 * Patterns repris de Sabotage Spatial (server/game.js), adaptés au jeu de
 * devinette de prix.
 *
 * La logique de manche vit dans server/game.js, injectée via init() pour
 * éviter tout require circulaire (game.js require rooms.js, jamais l'inverse).
 */

const TICK_MS = 250;
const DISCONNECT_GRACE_MS = 60000;   // délai de reconnexion en partie
const ROOM_EMPTY_TTL_MS = 120000;    // fermeture d'un salon sans humain

const MIN_PLAYERS = 1;               // jouable en solo (contre soi-même) et à plusieurs
const MAX_PLAYERS = 12;

const COLORS = [
  '#ef4444', '#3b82f6', '#22c55e', '#eab308', '#a855f7', '#ec4899',
  '#14b8a6', '#f97316', '#64748b', '#84cc16', '#06b6d4', '#f43f5e'
];

/* Avatars-emoji (un par couleur) : les joueurs peuvent en choisir un. */
const EMOJIS = [
  '🦊', '🐼', '🐧', '🦁', '🐸', '🦄',
  '🐙', '🦉', '🐯', '🐺', '🦅', '🐝'
];

const DEFAULT_SETTINGS = { rounds: 5, guessTime: 30, revealTime: 12, showDescription: true, city: '' };
const LIMITS = { rounds: [1, 15], guessTime: [10, 120], revealTime: [5, 30] };

const listings = require('./listings'); // pour valider le réglage de métropole

const rooms = new Map();
let game = null; // injecté par init()

const rnd = (n) => Math.floor(Math.random() * n);
const cleanText = (s, max) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);

function rid(len = 10) {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let s = '';
  for (let i = 0; i < len; i++) s += chars[rnd(chars.length)];
  return s;
}

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // sans I ni O (lisibilité)
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += chars[rnd(chars.length)];
    if (!rooms.has(c)) return c;
  }
}

/* ------------------------------------------------------------------ */
/* Salon                                                               */
/* ------------------------------------------------------------------ */

function createRoom(io) {
  const room = {
    io,
    code: makeCode(),
    hostId: null,
    phase: 'lobby',          // lobby | round | reveal | end
    players: new Map(),
    settings: { ...DEFAULT_SETTINGS },
    deck: [],                // annonces tirées pour la partie (complètes, avec prix)
    roundIndex: 0,
    current: null,           // annonce de la manche en cours (complète)
    endsAt: 0,
    revealUntil: 0,
    guesses: new Map(),      // playerId -> nombre (manche courante)
    scores: new Map(),       // playerId -> points cumulés
    streak: new Map(),       // playerId -> manches gagnées d'affilée
    stats: new Map(),        // playerId -> stats cumulées (superlatifs)
    lastReveal: null,        // dernière révélation (pour la reprise)
    paused: false,           // pause hôte
    pausedAt: 0,
    emptySince: Date.now(),
    interval: null
  };
  room.interval = setInterval(() => {
    try { tick(room); } catch (e) { console.error('tick', room.code, e); }
  }, TICK_MS);
  rooms.set(room.code, room);
  console.log(`[room ${room.code}] créé`);
  return room;
}

function destroyRoom(room) {
  clearInterval(room.interval);
  rooms.delete(room.code);
  console.log(`[room ${room.code}] détruit`);
}

function addPlayer(room, socket, name, emoji) {
  const used = new Set([...room.players.values()].map((p) => p.color));
  let color = 0;
  for (let i = 0; i < COLORS.length; i++) { if (!used.has(i)) { color = i; break; } }
  // emoji choisi par le joueur s'il est valide, sinon premier libre / par défaut
  let em = (typeof emoji === 'string' && EMOJIS.includes(emoji)) ? emoji : null;
  if (!em) {
    const usedEm = new Set([...room.players.values()].map((p) => p.emoji));
    em = EMOJIS.find((e) => !usedEm.has(e)) || EMOJIS[color % EMOJIS.length];
  }
  const p = {
    id: rid(8),
    token: rid(24),
    socketId: socket.id,
    name: cleanText(name, 16) || 'Joueur',
    color,
    emoji: em,
    connected: true,
    disconnectedAt: 0
  };
  room.players.set(p.id, p);
  room.scores.set(p.id, room.scores.get(p.id) || 0);
  if (!room.hostId) room.hostId = p.id;
  return p;
}

function removePlayer(room, p) {
  room.players.delete(p.id);
  room.guesses.delete(p.id);
  // les scores sont conservés tant que le salon vit (rejoin possible)
  if (room.hostId === p.id) {
    const next = [...room.players.values()].find((q) => q.connected) || [...room.players.values()][0];
    room.hostId = next ? next.id : null;
  }
  if (room.players.size === 0) { destroyRoom(room); return; }
  broadcastState(room);
}

/* ------------------------------------------------------------------ */
/* Diffusion                                                           */
/* ------------------------------------------------------------------ */

function emitRoom(room, ev, data) { room.io.to(room.code).emit(ev, data); }

function sendTo(room, p, ev, data) {
  if (!p || !p.socketId) return;
  const s = room.io.sockets.sockets.get(p.socketId);
  if (s) s.emit(ev, data);
}

function publicPlayer(room, p) {
  return {
    id: p.id, name: p.name, color: COLORS[p.color] || COLORS[0], emoji: p.emoji || '👤',
    connected: p.connected, score: room.scores.get(p.id) || 0
  };
}

function broadcastState(room) {
  emitRoom(room, 'room:state', {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    settings: room.settings,
    paused: !!room.paused,
    pausedAt: room.pausedAt || 0,
    players: [...room.players.values()].map((p) => publicPlayer(room, p)),
    round: room.phase === 'round' || room.phase === 'reveal'
      ? { index: room.roundIndex, total: room.totalRounds || room.settings.rounds, endsAt: room.endsAt }
      : null
  });
}

function sanitizeSettings(input) {
  const out = {};
  for (const [key, range] of Object.entries(LIMITS)) {
    if (input[key] != null) {
      const v = Math.round(Number(input[key]));
      if (Number.isFinite(v)) out[key] = Math.max(range[0], Math.min(range[1], v));
    }
  }
  if (typeof input.showDescription === 'boolean') out.showDescription = input.showDescription;
  if (input.city != null) {
    const c = cleanText(input.city, 40);
    out.city = (c && listings.metroSet().has(c)) ? c : ''; // '' = toute la France
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Boucle serveur                                                      */
/* ------------------------------------------------------------------ */

function tick(room) {
  const now = Date.now();

  // En pause : on gèle tout (minuteurs ET retrait des déconnectés).
  if (!room.paused) {
    for (const p of [...room.players.values()]) {
      if (!p.connected) {
        const grace = room.phase === 'lobby' ? 0 : DISCONNECT_GRACE_MS;
        if (now - p.disconnectedAt > grace) removePlayer(room, p);
      }
    }
    if (!rooms.has(room.code)) return;
  }

  const anyHuman = [...room.players.values()].some((p) => p.connected);
  if (anyHuman) room.emptySince = now;
  else if (now - room.emptySince > ROOM_EMPTY_TTL_MS) { destroyRoom(room); return; }

  if (!room.paused && game) game.tickRoom(room, now);
}

/* ------------------------------------------------------------------ */
/* Sockets                                                             */
/* ------------------------------------------------------------------ */

function getCtx(socket) {
  const d = socket.data || {};
  const room = d.code ? rooms.get(d.code) : null;
  const player = room ? room.players.get(d.pid) : null;
  return { room, player };
}

function attach(io, socket) {
  const safe = (fn) => (data, cb) => {
    try { fn(data || {}, typeof cb === 'function' ? cb : () => {}); }
    catch (e) { console.error('socket handler', e); }
  };

  socket.on('room:create', safe((data, cb) => {
    if (socket.data && socket.data.pid) return cb({ ok: false, error: 'Déjà dans un salon.' });
    const room = createRoom(io);
    const p = addPlayer(room, socket, data.name, data.emoji);
    socket.join(room.code);
    socket.data = { code: room.code, pid: p.id };
    cb({ ok: true, code: room.code, you: p.id, token: p.token });
    broadcastState(room);
  }));

  socket.on('room:join', safe((data, cb) => {
    if (socket.data && socket.data.pid) return cb({ ok: false, error: 'Déjà dans un salon.' });
    const room = rooms.get(String(data.code || '').toUpperCase().trim());
    if (!room) return cb({ ok: false, error: "Ce salon n'existe pas." });
    if (room.phase !== 'lobby') return cb({ ok: false, error: 'La partie est déjà en cours.' });
    if (room.players.size >= MAX_PLAYERS) return cb({ ok: false, error: `Salon complet (${MAX_PLAYERS} max).` });
    const p = addPlayer(room, socket, data.name, data.emoji);
    socket.join(room.code);
    socket.data = { code: room.code, pid: p.id };
    cb({ ok: true, code: room.code, you: p.id, token: p.token });
    broadcastState(room);
  }));

  socket.on('room:rejoin', safe((data, cb) => {
    const room = rooms.get(String(data.code || '').toUpperCase().trim());
    if (!room) return cb({ ok: false });
    const p = [...room.players.values()].find((q) => q.token === data.token);
    if (!p) return cb({ ok: false });
    p.socketId = socket.id;
    p.connected = true;
    socket.join(room.code);
    socket.data = { code: room.code, pid: p.id };
    cb({ ok: true, code: room.code, you: p.id, token: p.token });
    broadcastState(room);
    if (game && (room.phase === 'round' || room.phase === 'reveal')) {
      sendTo(room, p, 'game:resync', game.buildResync(room, p));
    }
  }));

  socket.on('room:leave', safe(() => {
    const { room, player } = getCtx(socket);
    if (!room || !player) return;
    socket.leave(room.code);
    socket.data = {};
    removePlayer(room, player);
  }));

  socket.on('disconnect', () => {
    const { room, player } = getCtx(socket);
    if (!room || !player) return;
    player.connected = false;
    player.disconnectedAt = Date.now();
    broadcastState(room);
  });

  socket.on('room:settings', safe((data) => {
    const { room, player } = getCtx(socket);
    if (!room || !player || room.hostId !== player.id || room.phase !== 'lobby') return;
    Object.assign(room.settings, sanitizeSettings(data.settings || {}));
    broadcastState(room);
  }));

  socket.on('game:start', safe((data, cb) => {
    const { room, player } = getCtx(socket);
    if (!room || !player || room.hostId !== player.id || room.phase !== 'lobby') return;
    if (room.players.size < MIN_PLAYERS) return cb({ ok: false, error: `Il faut au moins ${MIN_PLAYERS} joueur.` });
    if (!game) return cb({ ok: false, error: 'Moteur indisponible.' });
    const res = game.startGame(room);
    if (!res.ok) return cb(res);
    cb({ ok: true });
  }));

  socket.on('game:again', safe(() => {
    const { room, player } = getCtx(socket);
    if (!room || !player || room.hostId !== player.id || room.phase !== 'end') return;
    if (game) game.resetToLobby(room);
  }));

  // ---- Contrôles hôte en cours de partie ----
  socket.on('game:pause', safe(() => {
    const { room, player } = getCtx(socket);
    if (!room || !player || room.hostId !== player.id) return;
    if (game) game.pauseToggle(room);
  }));

  socket.on('game:skip', safe(() => {
    const { room, player } = getCtx(socket);
    if (!room || !player || room.hostId !== player.id) return;
    if (game) game.skipRound(room);
  }));

  socket.on('game:tolobby', safe(() => {
    const { room, player } = getCtx(socket);
    if (!room || !player || room.hostId !== player.id || room.phase === 'lobby') return;
    if (game) game.resetToLobby(room);
  }));

  socket.on('guess', safe((data) => {
    const { room, player } = getCtx(socket);
    if (!room || !player) return;
    if (game) game.handleGuess(room, player, data.value);
  }));

  socket.on('chat', safe((data) => {
    const { room, player } = getCtx(socket);
    if (!room || !player) return;
    const text = cleanText(data.text, 200);
    if (!text) return;
    const now = Date.now();
    if (now - (player.lastChat || 0) < 400) return;
    player.lastChat = now;
    emitRoom(room, 'chat', {
      from: player.id, name: player.name,
      color: COLORS[player.color] || COLORS[0], emoji: player.emoji || '👤', text, t: now
    });
  }));
}

function init(g) { game = g; }

module.exports = {
  init, attach,
  // helpers exposés au moteur de jeu
  emitRoom, sendTo, broadcastState, publicPlayer, destroyRoom,
  rooms, COLORS, MAX_PLAYERS, MIN_PLAYERS
};
