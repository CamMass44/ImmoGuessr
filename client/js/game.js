'use strict';
/* Câblage des contrôles + minuteur. */
(() => {

  function parsePrice(str) {
    const n = parseInt(String(str).replace(/[^\d]/g, ''), 10);
    return Number.isFinite(n) ? n : null;
  }
  function fmtInput(n) { return Number(n).toLocaleString('fr-FR'); }

  function buildEmojiPicker() {
    const wrap = $('emoji-pick');
    if (!wrap) return;
    const saved = localStorage.getItem('ig_emoji');
    if (saved && AVATARS.includes(saved)) App.emoji = saved;
    const render = () => {
      wrap.innerHTML = AVATARS.map((e) =>
        `<button type="button" class="emoji-opt${e === App.emoji ? ' sel' : ''}" data-emoji="${e}">${e}</button>`
      ).join('');
    };
    render();
    wrap.onclick = (ev) => {
      const b = ev.target.closest('.emoji-opt');
      if (!b) return;
      App.emoji = b.dataset.emoji;
      localStorage.setItem('ig_emoji', App.emoji);
      render();
    };
  }

  function bindHome() {
    const savedName = localStorage.getItem('ig_name');
    if (savedName) $('home-name').value = savedName;
    buildEmojiPicker();

    $('btn-create').onclick = () => {
      const name = $('home-name').value.trim();
      if (!name) return toast('Choisis un pseudo.');
      Net.create(name);
    };
    $('btn-join').onclick = () => {
      const name = $('home-name').value.trim();
      const code = $('home-code').value.trim().toUpperCase();
      if (!name) return toast('Choisis un pseudo.');
      if (code.length !== 4) return toast('Le code fait 4 lettres.');
      Net.join(code, name);
    };
    $('home-code').addEventListener('input', (e) => {
      e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, '');
    });

    // Code d'invitation dans l'URL : ?c=ABCD
    const urlCode = new URLSearchParams(location.search).get('c');
    if (urlCode) $('home-code').value = urlCode.toUpperCase().slice(0, 4);
  }

  function bindLobby() {
    $('btn-copy').onclick = () => {
      const link = `${location.origin}${location.pathname}?c=${App.code}`;
      navigator.clipboard.writeText(link).then(() => toast('Lien copié ✓'))
        .catch(() => toast(link));
    };
    $('btn-leave').onclick = () => Net.leave();
    $('btn-start').onclick = () => Net.startGame();

    const pushSettings = () => {
      if (!App.isHost()) return;
      Net.setSettings({
        rounds: parseInt($('set-rounds').value, 10),
        guessTime: parseInt($('set-guessTime').value, 10),
        revealTime: parseInt($('set-revealTime').value, 10),
        city: $('set-city').value,
        showDescription: $('set-showDescription').checked
      });
    };
    for (const id of ['set-rounds', 'set-guessTime', 'set-revealTime', 'set-city', 'set-showDescription']) {
      $(id).addEventListener('change', pushSettings);
    }

    loadMetros();
  }

  /* Peuple la liste des métropoles jouables depuis le serveur. */
  function loadMetros() {
    fetch('/api/metros').then((r) => r.json()).then((list) => {
      const sel = $('set-city');
      if (!sel || !Array.isArray(list)) return;
      const current = App.settings && App.settings.city ? App.settings.city : sel.value;
      for (const m of list) {
        const opt = document.createElement('option');
        opt.value = m.name;
        opt.textContent = `📍 ${m.name} (${m.count})`;
        sel.appendChild(opt);
      }
      if (current) sel.value = current; // restaure la sélection si possible
    }).catch(() => { /* liste indisponible : on garde « Toute la France » */ });
  }

  function bindGame() {
    $('ph-prev').onclick = () => { App.photoIndex--; UI.updatePhoto(); };
    $('ph-next').onclick = () => { App.photoIndex++; UI.updatePhoto(); };

    const input = $('guess-input');
    const slider = $('guess-slider');

    slider.addEventListener('input', () => {
      const price = sliderToPrice(Number(slider.value));
      input.value = fmtInput(price);
    });
    input.addEventListener('input', () => {
      const n = parsePrice(input.value);
      if (n != null) {
        input.value = fmtInput(n);
        slider.value = priceToSlider(n);
      }
    });

    const submit = () => {
      if (App.paused) return toast('Partie en pause.');
      const n = parsePrice(input.value);
      if (n == null || n <= 0) return toast('Saisis un montant valide.');
      Net.sendGuess(n);
    };
    $('btn-guess').onclick = submit;
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });

    $('btn-board').onclick = () => UI.openBoard();
    $('board-close').onclick = () => UI.closeBoard();

    // Contrôles hôte
    $('btn-pause').onclick = () => Net.pause();
    $('btn-skip').onclick = () => Net.skip();
    $('btn-tolobby').onclick = () => {
      if (confirm('Arrêter la partie et revenir au salon ?')) Net.toLobby();
    };
  }

  function bindEnd() {
    $('btn-again').onclick = () => Net.again();
    $('btn-end-leave').onclick = () => Net.leave();
  }

  /* Boucle d'affichage du minuteur. */
  function loop() {
    UI.updateTimer();
    requestAnimationFrame(loop);
  }

  window.addEventListener('DOMContentLoaded', () => {
    bindHome();
    bindLobby();
    bindGame();
    bindEnd();
    Net.connect();
    requestAnimationFrame(loop);
  });
})();
