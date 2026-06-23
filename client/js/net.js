'use strict';
/* Couche réseau : Socket.io + reconnexion automatique. */
window.Net = (() => {

  function saveSession() {
    if (App.code && App.token) {
      localStorage.setItem('ig_session', JSON.stringify({ code: App.code, token: App.token }));
    }
    if (App.name) localStorage.setItem('ig_name', App.name);
  }
  function clearSession() { localStorage.removeItem('ig_session'); }

  function onJoined(res) {
    App.code = res.code; App.you = res.you; App.token = res.token;
    saveSession();
  }

  function applyRoomState(d) {
    App.code = d.code;
    App.hostId = d.hostId;
    App.phase = d.phase;
    App.settings = d.settings || App.settings;
    App.paused = !!d.paused;
    App.pausedAt = d.pausedAt || 0;
    if (d.round) {
      App.round = d.round;
      if (d.round.endsAt) App.endsAt = d.round.endsAt; // gardé à jour après pause/reprise
    }

    const seen = new Set();
    for (const p of d.players) {
      seen.add(p.id);
      const cur = App.players.get(p.id);
      if (cur) Object.assign(cur, p);
      else App.players.set(p.id, { ...p });
    }
    for (const id of [...App.players.keys()]) if (!seen.has(id)) App.players.delete(id);

    UI.updateHostControls();
    UI.updatePauseBanner();

    if (d.phase === 'lobby') { UI.show('lobby'); UI.refreshLobby(); }
    else if (d.phase === 'end') {
      // Reconstruit un classement depuis les scores connus (utile après refresh).
      // On réutilise les superlatifs reçus à game:over (App.awards).
      const ranking = [...App.players.values()]
        .map((p) => ({ playerId: p.id, name: p.name, color: p.color, emoji: p.emoji, score: p.score || 0 }))
        .sort((a, b) => b.score - a.score);
      UI.endScreen({ ranking, awards: App.awards });
    }
    else if (d.phase === 'round' || d.phase === 'reveal') {
      // garde la barre de scores à jour (gains, joueurs partis/déconnectés)
      UI.renderScoreboard();
    }
    // round / reveal : le contenu (annonce, révélation) est piloté par
    // round:start / round:reveal / resync
  }

  function connect() {
    const socket = io();
    App.socket = socket;

    socket.on('connect', () => {
      if (App.code && App.token) {
        socket.emit('room:rejoin', { code: App.code, token: App.token }, (res) => {
          if (!res || !res.ok) { clearSession(); App.code = null; UI.show('home'); }
          else toast('Reconnecté ✓');
        });
        return;
      }
      const saved = localStorage.getItem('ig_session');
      if (saved) {
        try {
          const s = JSON.parse(saved);
          socket.emit('room:rejoin', { code: s.code, token: s.token }, (res) => {
            if (res && res.ok) { App.code = res.code; App.you = res.you; App.token = res.token; toast('Session restaurée ✓'); }
            else clearSession();
          });
        } catch (e) { clearSession(); }
      }
    });

    socket.on('disconnect', () => { if (App.code) toast('Connexion perdue… reconnexion'); });

    socket.on('room:state', applyRoomState);

    socket.on('round:start', (d) => {
      App.phase = 'round';
      UI.startRound(d);
    });

    socket.on('round:progress', (d) => UI.roundProgress(d));

    socket.on('guess:ok', (d) => {
      App.myGuess = d.value;
      UI.setGuessSubmitted();
    });

    socket.on('round:reveal', (d) => {
      App.phase = 'reveal';
      UI.reveal(d);
    });

    socket.on('game:over', (d) => {
      App.phase = 'end';
      App.awards = d.awards || [];
      UI.endScreen(d);
    });

    socket.on('game:resync', (d) => {
      App.phase = d.phase;
      App.settings = d.settings || App.settings;
      App.round = { index: d.index, total: d.total };
      if (d.phase === 'round') {
        UI.startRound({
          listing: d.listing, index: d.index, total: d.total,
          endsAt: d.endsAt, showDescription: d.showDescription
        });
        if (d.myGuess != null) { App.myGuess = d.myGuess; UI.setGuessSubmitted(); $('guess-input').value = d.myGuess.toLocaleString('fr-FR'); }
      } else if (d.phase === 'reveal') {
        UI.show('game');
        UI.ensureMap();
        UI.reveal(d);
      }
    });

    socket.on('chat', () => { /* chat non affiché en jeu pour l'instant */ });
  }

  /* ---- Émissions ---- */
  function create(name) {
    App.name = name;
    App.socket.emit('room:create', { name, emoji: App.emoji }, (res) => {
      if (res && res.ok) onJoined(res);
      else toast((res && res.error) || 'Erreur lors de la création.');
    });
  }
  function join(code, name) {
    App.name = name;
    App.socket.emit('room:join', { code, name, emoji: App.emoji }, (res) => {
      if (res && res.ok) onJoined(res);
      else toast((res && res.error) || 'Impossible de rejoindre.');
    });
  }
  function leave() {
    App.socket.emit('room:leave');
    clearSession();
    App.code = null; App.you = null; App.token = null;
    App.players.clear();
    App.phase = 'home';
    UI.show('home');
  }
  function setSettings(settings) { App.socket.emit('room:settings', { settings }); }
  function startGame() { App.socket.emit('game:start', {}, (res) => { if (res && !res.ok) toast(res.error || 'Impossible de lancer.'); }); }
  function again() { App.socket.emit('game:again'); }
  function sendGuess(value) { App.socket.emit('guess', { value }); }
  function pause() { App.socket.emit('game:pause'); }
  function skip() { App.socket.emit('game:skip'); }
  function toLobby() { App.socket.emit('game:tolobby'); }

  return { connect, create, join, leave, setSettings, startGame, again, sendGuess, pause, skip, toLobby };
})();
