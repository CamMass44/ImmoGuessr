'use strict';
/*
 * Remplit le cache local data/listings.json à partir d'un fournisseur.
 * C'est le SEUL point qui consomme une source externe : on l'exécute
 * ponctuellement (npm run fetch), jamais pendant une partie.
 *
 *   npm run fetch                 # provider par défaut (DVF, open data gratuit)
 *   PROVIDER=melo npm run fetch   # via l'API Melo (nécessite MELO_API_KEY)
 *
 * En cas d'échec, le fichier n'est pas écrit et le jeu continue de tourner
 * sur data/listings.sample.json.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { fetchFromBienici } = require('../server/providers/bienici');
const { fetchFromDvf } = require('../server/providers/dvf');
const { fetchFromMelo } = require('../server/providers/melo');

const OUT = path.join(__dirname, '..', 'data', 'listings.json');

function isValid(l) {
  return l
    && typeof l.id === 'string'
    && Number.isFinite(l.price) && l.price > 0
    && Number.isFinite(l.lat) && Number.isFinite(l.lon);
  // photos optionnelles : DVF n'a pas de vraies photos d'annonce.
}

async function collect() {
  const provider = (process.env.PROVIDER || 'bienici').toLowerCase();
  const limit = Number(process.env.FETCH_LIMIT || 200);
  if (provider === 'melo') {
    console.log('Provider : Melo');
    return fetchFromMelo(process.env.MELO_API_KEY, { limit });
  }
  if (provider === 'dvf') {
    console.log('Provider : DVF (open data data.gouv.fr) — sans photos');
    return fetchFromDvf({
      year: Number(process.env.DVF_YEAR || 2024),
      perCommune: Number(process.env.DVF_PER_COMMUNE || 10),
      limit
    });
  }
  console.log("Provider : Bien'ici — vraies annonces avec photos");
  return fetchFromBienici({
    limit,
    pages: Number(process.env.BIENICI_PAGES || 12),
    perPage: Number(process.env.BIENICI_PER_PAGE || 30)
  });
}

async function main() {
  const raw = await collect();
  const clean = (Array.isArray(raw) ? raw : []).filter(isValid);
  if (clean.length === 0) throw new Error('Aucune annonce valide récupérée — fichier non écrit.');
  fs.writeFileSync(OUT, JSON.stringify(clean, null, 2), 'utf8');
  console.log(`✓ ${clean.length} annonce(s) écrites dans ${OUT}`);
}

main().catch((e) => {
  console.error('✗ Échec :', e.message);
  console.error('  Le jeu reste fonctionnel via data/listings.sample.json.');
  process.exit(1);
});
