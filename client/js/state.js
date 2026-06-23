'use strict';
/* État global partagé + petits utilitaires. */

const $ = (id) => document.getElementById(id);

/* Avatars-emoji proposés à l'accueil (doivent matcher EMOJIS côté serveur). */
const AVATARS = ['🦊', '🐼', '🐧', '🦁', '🐸', '🦄', '🐙', '🦉', '🐯', '🐺', '🦅', '🐝'];

const App = {
  socket: null,
  code: null,
  you: null,
  token: null,
  name: '',
  emoji: AVATARS[Math.floor(Math.random() * AVATARS.length)], // avatar choisi
  hostId: null,
  phase: 'home',           // home | lobby | round | reveal | end
  settings: {},
  paused: false,
  pausedAt: 0,
  awards: [],              // superlatifs de fin (reçus à game:over)
  players: new Map(),      // id -> { id, name, color, emoji, connected, score }

  // manche courante
  round: { index: 0, total: 0 },
  listing: null,           // vue publique (sans prix)
  endsAt: 0,
  photoIndex: 0,
  myGuess: null,
  submitted: false,

  isHost() { return App.you && App.you === App.hostId; }
};

let _toastTimer = null;
function toast(msg, ms = 3000) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

/* Formatage € : 250000 -> "250 000 €" */
function fmtEur(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  return Math.round(Number(n)).toLocaleString('fr-FR') + ' €';
}

/* Curseur logarithmique : position 0..1000 <-> prix 10 000 .. 3 000 000 €. */
const SLIDER_MIN = 10000;
const SLIDER_MAX = 3000000;
function sliderToPrice(pos) {
  const t = Math.max(0, Math.min(1, pos / 1000));
  const v = SLIDER_MIN * Math.pow(SLIDER_MAX / SLIDER_MIN, t);
  return Math.round(v / 1000) * 1000;
}
function priceToSlider(price) {
  const p = Math.max(SLIDER_MIN, Math.min(SLIDER_MAX, Number(price) || SLIDER_MIN));
  const t = Math.log(p / SLIDER_MIN) / Math.log(SLIDER_MAX / SLIDER_MIN);
  return Math.round(t * 1000);
}
