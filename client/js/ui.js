'use strict';
/* Rendu des écrans, carte Leaflet, carrousel photos, classements. */
window.UI = (() => {

  let map = null;
  let marker = null;
  let roundDeltas = null;   // playerId -> points gagnés à la manche révélée (badges +X)

  function show(name) {
    for (const s of document.querySelectorAll('.screen')) s.classList.add('hidden');
    const el = $('screen-' + name);
    if (el) el.classList.remove('hidden');
  }

  /* ---- Lobby ---- */

  function refreshLobby() {
    $('lobby-code').textContent = App.code || '';
    const players = [...App.players.values()];
    $('lobby-count').textContent = `(${players.length})`;
    $('lobby-players').innerHTML = players.map((p) => `
      <div class="player-row${p.connected ? '' : ' off'}">
        <span class="dot" style="background:${p.color}"></span>
        <span class="pname">${esc(p.name)}</span>
        ${p.id === App.hostId ? '<span class="badge">hôte</span>' : ''}
        ${p.id === App.you ? '<span class="badge you">toi</span>' : ''}
      </div>`).join('');

    syncSettings();
    const host = App.isHost();
    $('settings-who').textContent = host ? '(tu es l\'hôte)' : '(lecture seule)';
    for (const el of document.querySelectorAll('.lobby-settings input, .lobby-settings select')) el.disabled = !host;
    $('btn-start').classList.toggle('hidden', !host);
    $('lobby-status').textContent = host ? 'Prêt à lancer quand tu veux.' : 'En attente de l\'hôte…';
  }

  function syncSettings() {
    const s = App.settings || {};
    if (s.rounds != null) $('set-rounds').value = s.rounds;
    if (s.guessTime != null) $('set-guessTime').value = s.guessTime;
    if (s.revealTime != null) $('set-revealTime').value = s.revealTime;
    if (s.city != null) $('set-city').value = s.city;
    if (s.showDescription != null) $('set-showDescription').checked = !!s.showDescription;
  }

  /* ---- Manche ---- */

  function startRound(d) {
    App.listing = d.listing;
    App.round = { index: d.index, total: d.total };
    App.endsAt = d.endsAt;
    App.photoIndex = 0;
    App.myGuess = null;
    App.submitted = false;
    App.settings.showDescription = d.showDescription;

    $('round-label').textContent = `Manche ${d.index + 1}/${d.total}`;
    roundDeltas = null;        // nouvelle manche : plus de badges de gain
    renderScoreboard();
    updatePhoto();
    renderInfo();
    resetGuessBox();
    $('reveal').classList.add('hidden');
    $('board').classList.add('hidden');
    show('game');
    ensureMap();
    setMarker(d.listing.lat, d.listing.lon, `📍 ${esc(d.listing.city || 'Localisation')}`);
  }

  function renderInfo() {
    const l = App.listing || {};
    const tags = [];
    if (l.type) tags.push(l.type);
    if (l.rooms) tags.push(`${l.rooms} pièces`);
    if (l.surface) tags.push(`${l.surface} m²`);
    if (l.city) tags.push('📍 ' + l.city);
    $('li-tags').innerHTML = tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('');

    // Badge DPE (classe énergie), affiché clairement quand disponible
    const dpeEl = $('li-dpe');
    const dpe = l.dpe && /^[A-G]$/.test(l.dpe) ? l.dpe : null;
    if (dpe) {
      const kwh = l.energyValue ? `<span class="dpe-kwh">${l.energyValue} kWh/m²/an</span>` : '';
      dpeEl.innerHTML = `<span class="dpe-label">DPE</span>`
        + `<span class="dpe-grade dpe-${dpe}">${dpe}${kwh}</span>`;
      dpeEl.classList.remove('hidden');
    } else {
      dpeEl.innerHTML = '';
      dpeEl.classList.add('hidden');
    }

    const showDesc = App.settings.showDescription && l.description;
    $('li-desc').textContent = showDesc ? l.description : '';
    $('li-desc').classList.toggle('hidden', !showDesc);
  }

  function updatePhoto() {
    const photos = (App.listing && App.listing.photos) || [];
    const img = $('photo');
    const noPhoto = $('no-photo');
    if (photos.length === 0) {
      img.classList.add('hidden');
      noPhoto.classList.remove('hidden');
      noPhoto.textContent = `${iconFor(App.listing && App.listing.type)}\nPas de photo (donnée DVF) — fie-toi au lieu et aux caractéristiques`;
      $('ph-count').classList.add('hidden');
      $('ph-prev').classList.add('hidden');
      $('ph-next').classList.add('hidden');
      return;
    }
    const i = ((App.photoIndex % photos.length) + photos.length) % photos.length;
    App.photoIndex = i;
    noPhoto.classList.add('hidden');
    img.classList.remove('hidden');
    img.onerror = () => { img.classList.add('hidden'); noPhoto.classList.remove('hidden'); noPhoto.textContent = '🗺️\nVisuel indisponible'; };
    img.onload = () => { img.classList.remove('hidden'); noPhoto.classList.add('hidden'); };
    img.src = photos[i];
    $('ph-count').classList.remove('hidden');
    $('ph-count').textContent = `${i + 1}/${photos.length}`;
    const multi = photos.length > 1;
    $('ph-prev').classList.toggle('hidden', !multi);
    $('ph-next').classList.toggle('hidden', !multi);
  }

  function iconFor(type) {
    if (type === 'Maison') return '🏡';
    if (type === 'Appartement') return '🏢';
    return '🏠';
  }

  function resetGuessBox() {
    $('guess-input').value = '';
    $('guess-slider').value = priceToSlider(250000);
    $('guess-status').textContent = '';
    $('btn-guess').disabled = false;
    $('btn-guess').textContent = '✓ Valider mon estimation';
    $('guess-box').classList.remove('done');
  }

  function setGuessSubmitted() {
    App.submitted = true;
    $('btn-guess').textContent = '✓ Estimation enregistrée (modifiable)';
    $('guess-box').classList.add('done');
  }

  function roundProgress(d) {
    if (App.phase !== 'round') return;
    $('guess-status').textContent = `${d.guessed}/${d.total} joueur(s) ont estimé`;
  }

  function updateTimer() {
    if (App.phase !== 'round') return;
    const total = (App.settings.guessTime || 30) * 1000;
    const left = Math.max(0, App.endsAt - Date.now());
    $('timer-bar').style.width = Math.max(0, Math.min(100, (left / total) * 100)) + '%';
    $('timer-text').textContent = Math.ceil(left / 1000) + 's';
  }

  /* ---- Carte ---- */

  function ensureMap() {
    if (map) { setTimeout(() => map.invalidateSize(), 50); return; }
    map = L.map('map', { attributionControl: true, zoomControl: true })
      .setView([46.6, 2.5], 5);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© OpenStreetMap'
    }).addTo(map);
    setTimeout(() => map.invalidateSize(), 50);
  }

  function setMarker(lat, lon, popup, zoom) {
    if (!map) return;
    if (marker) marker.remove();
    marker = L.marker([lat, lon]).addTo(map).bindPopup(popup);
    map.setView([lat, lon], zoom || 6);
    if (popup) marker.openPopup();
  }

  /* ---- Révélation ---- */

  function reveal(d) {
    // met à jour les scores cumulés connus + prépare les badges « +points »
    if (Array.isArray(d.leaderboard)) {
      for (const e of d.leaderboard) {
        const p = App.players.get(e.playerId);
        if (p) p.score = e.score;
      }
    }
    roundDeltas = {};
    for (const r of d.results) if (r.points > 0) roundDeltas[r.playerId] = r.points;
    renderScoreboard();

    $('rv-price').textContent = fmtEur(d.price);
    $('rv-loc').textContent = [d.city, d.postalCode].filter(Boolean).join(' · ');
    $('rv-results').innerHTML = d.results.map((r) => {
      const me = r.playerId === App.you ? ' me' : '';
      const g = r.guess == null ? '—' : fmtEur(r.guess);
      const err = r.errPct == null ? '' : ` <span class="err">(${r.errPct > 0 ? '±' : ''}${r.errPct}%)</span>`;
      return `<div class="rv-row${me}">
        <span class="dot" style="background:${r.color}"></span>
        <span class="pname">${esc(r.name)}</span>
        <span class="rv-guess">${g}${err}</span>
        <span class="rv-pts">+${r.points}</span>
      </div>`;
    }).join('');

    const src = $('rv-source');
    if (d.sourceUrl) { src.href = d.sourceUrl; src.classList.remove('hidden'); }
    else src.classList.add('hidden');

    $('rv-next').textContent = d.last ? 'Dernière manche — résultats finaux à venir…' : 'Manche suivante dans quelques secondes…';
    $('reveal').classList.remove('hidden');

    if (map) setMarker(d.lat, d.lon, `💶 ${fmtEur(d.price)}<br>${esc(d.city || '')}`, 7);
  }

  /* ---- Barre de scores en direct ---- */

  /* Toujours visible pendant la partie : classement compact, trié, « toi »
     surligné, médailles pour le podium, badge +points à la révélation. */
  function renderScoreboard() {
    const el = $('scoreboard');
    if (!el) return;
    const list = [...App.players.values()].sort((a, b) => (b.score || 0) - (a.score || 0));
    const medals = ['🥇', '🥈', '🥉'];
    el.innerHTML = list.map((p, i) => {
      const me = p.id === App.you ? ' me' : '';
      const off = p.connected ? '' : ' off';
      const rank = medals[i] || (i + 1);
      const d = roundDeltas && roundDeltas[p.id];
      const delta = d ? `<span class="sb-delta">+${d}</span>` : '';
      return `<div class="sb-chip${me}${off}">
        <span class="sb-rank">${rank}</span>
        <span class="dot" style="background:${p.color}"></span>
        <span class="sb-name">${esc(p.name)}</span>
        <span class="sb-score">${p.score || 0}</span>
        ${delta}
      </div>`;
    }).join('');
  }

  /* ---- Classement ---- */

  function openBoard() {
    const list = [...App.players.values()].sort((a, b) => (b.score || 0) - (a.score || 0));
    $('board-list').innerHTML = list.map((p, i) => `
      <div class="board-row${p.id === App.you ? ' me' : ''}">
        <span class="rank">${i + 1}</span>
        <span class="dot" style="background:${p.color}"></span>
        <span class="pname">${esc(p.name)}</span>
        <span class="score">${p.score || 0}</span>
      </div>`).join('');
    $('board').classList.remove('hidden');
  }
  function closeBoard() { $('board').classList.add('hidden'); }

  /* ---- Fin ---- */

  function endScreen(d) {
    const r = d.ranking || [];
    const medals = ['🥇', '🥈', '🥉'];
    $('end-podium').innerHTML = r.slice(0, 3).map((p, i) => `
      <div class="podium-item p${i}">
        <div class="medal">${medals[i]}</div>
        <span class="dot" style="background:${p.color}"></span>
        <div class="pname">${esc(p.name)}</div>
        <div class="score">${p.score}</div>
      </div>`).join('');
    $('end-ranking').innerHTML = r.slice(3).map((p, i) => `
      <div class="board-row${p.playerId === App.you ? ' me' : ''}">
        <span class="rank">${i + 4}</span>
        <span class="dot" style="background:${p.color}"></span>
        <span class="pname">${esc(p.name)}</span>
        <span class="score">${p.score}</span>
      </div>`).join('');
    $('btn-again').classList.toggle('hidden', !App.isHost());
    $('end-wait').classList.toggle('hidden', App.isHost());
    show('end');
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  return {
    show, refreshLobby, syncSettings,
    startRound, renderInfo, updatePhoto, setGuessSubmitted, roundProgress, updateTimer,
    reveal, openBoard, closeBoard, renderScoreboard, endScreen, ensureMap
  };
})();
