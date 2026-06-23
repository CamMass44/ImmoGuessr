'use strict';
/*
 * Chargement du pool d'annonces (cache local) et préparation des manches.
 * Le moteur de jeu ne dépend que du schéma normalisé d'une annonce :
 *   { id, price, lat, lon, city, postalCode, surface, rooms, type, description, photos[], sourceUrl }
 *
 * Source : data/listings.json (rempli par scripts/fetch-listings.js depuis un
 * fournisseur comme Melo). À défaut, on retombe sur data/listings.sample.json
 * afin que le jeu fonctionne immédiatement, sans aucune clé d'API.
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const POOL_FILE = path.join(DATA_DIR, 'listings.json');
const SAMPLE_FILE = path.join(DATA_DIR, 'listings.sample.json');

let pool = [];
let source = 'aucune';

function isValid(l) {
  return l
    && typeof l.id === 'string'
    && Number.isFinite(l.price) && l.price > 0
    && Number.isFinite(l.lat) && Number.isFinite(l.lon);
  // photos optionnelles : certaines sources (DVF) n'ont pas de photo d'annonce.
}

function load() {
  let raw = null;
  if (fs.existsSync(POOL_FILE)) { raw = POOL_FILE; source = 'data/listings.json'; }
  else if (fs.existsSync(SAMPLE_FILE)) { raw = SAMPLE_FILE; source = 'data/listings.sample.json (seed)'; }

  if (!raw) {
    pool = [];
    console.warn('[listings] aucun fichier de données trouvé');
    return;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(raw, 'utf8'));
    pool = (Array.isArray(parsed) ? parsed : []).filter(isValid);
    console.log(`[listings] ${pool.length} annonce(s) chargée(s) depuis ${source}`);
  } catch (e) {
    pool = [];
    console.error('[listings] échec de lecture', raw, e.message);
  }
}

function count() { return pool.length; }
function info() { return { count: pool.length, source }; }

const MIN_PER_METRO = 12; // seuil pour proposer une métropole au filtre de partie

/*
 * Liste des métropoles jouables (assez d'annonces) : [{ name, count }].
 * Sert à peupler le réglage « ville » d'une partie.
 */
function metros() {
  const counts = new Map();
  for (const l of pool) {
    if (!l.metro) continue;
    counts.set(l.metro, (counts.get(l.metro) || 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, n]) => n >= MIN_PER_METRO)
    .map(([name, n]) => ({ name, count: n }))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

/* Ensemble des métropoles valides (pour valider un réglage entrant). */
function metroSet() { return new Set(metros().map((m) => m.name)); }

/*
 * Tire `n` annonces distinctes au hasard (mélange Fisher-Yates partiel).
 * Si `metro` est fourni, restreint au pool de cette métropole.
 * Renvoie les objets complets (avec prix) — réservés au serveur.
 */
function pick(n, metro) {
  const arr = (metro ? pool.filter((l) => l.metro === metro) : pool).slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, Math.min(n, arr.length));
}

/*
 * Vue « manche » envoyée au client PENDANT la devinette : tout sauf le prix
 * et l'URL source (anti-triche). Le prix n'est révélé qu'à la phase reveal.
 */
function publicView(l) {
  return {
    id: l.id,
    lat: l.lat,
    lon: l.lon,
    city: l.city || '',
    postalCode: l.postalCode || '',
    surface: l.surface || null,
    rooms: l.rooms || null,
    type: l.type || '',
    dpe: l.dpe || null,                 // classe énergie A–G (aide à estimer, pas le prix)
    energyValue: l.energyValue || null, // consommation kWh/m²/an (si dispo)
    description: l.description || '',
    photos: Array.isArray(l.photos) ? l.photos.slice() : []
  };
}

load();

module.exports = { load, count, info, metros, metroSet, pick, publicView };
