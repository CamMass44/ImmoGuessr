'use strict';
/*
 * Remplit le cache local data/listings.json à partir d'un fournisseur.
 * C'est le SEUL point qui consomme une source externe : on l'exécute
 * ponctuellement (npm run fetch), jamais pendant une partie.
 *
 *   npm run fetch                 # provider par défaut (Bien'ici : vraies annonces + photos + DPE)
 *   PROVIDER=dvf npm run fetch    # open data DVF (gratuit, sans photos)
 *   PROVIDER=melo npm run fetch   # via l'API Melo (nécessite MELO_API_KEY)
 *
 * En cas d'échec, le fichier n'est pas écrit et le jeu continue de tourner
 * sur data/listings.json existant (ou data/listings.sample.json).
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { fetchFromBienici } = require('../server/providers/bienici');
const { fetchFromDvf } = require('../server/providers/dvf');
const { fetchFromMelo } = require('../server/providers/melo');

const OUT = path.join(__dirname, '..', 'data', 'listings.json');

/* Départements d'Île-de-France (région parisienne), repérés par le code postal. */
const IDF_DEPTS = new Set(['75', '77', '78', '91', '92', '93', '94', '95']);
const isIdf = (l) => IDF_DEPTS.has(String(l.postalCode || '').slice(0, 2));

/*
 * Villes interrogées zone par zone (pool géographiquement varié). Sans ça, la
 * recherche « France » par pertinence renvoie ~50 % d'annonces franciliennes.
 * Paris est inclus mais sera ramené sous le plafond IDF (voir capIdf).
 */
const CITIES = [
  'Paris', 'Lyon', 'Marseille', 'Toulouse', 'Nice', 'Nantes', 'Montpellier',
  'Strasbourg', 'Bordeaux', 'Lille', 'Rennes', 'Reims', 'Le Havre',
  'Saint-Étienne', 'Toulon', 'Grenoble', 'Dijon', 'Angers', 'Nîmes',
  'Clermont-Ferrand', 'Le Mans', 'Aix-en-Provence', 'Brest', 'Tours',
  'Amiens', 'Limoges', 'Annecy', 'Perpignan', 'Besançon', 'Metz',
  'Orléans', 'Rouen', 'Mulhouse', 'Caen', 'Nancy', 'Avignon', 'Poitiers',
  'La Rochelle', 'Pau', 'Bayonne', 'Lorient', 'Chambéry', 'Valence',
  'Quimper', 'Vannes', 'Béziers', 'Troyes', 'Niort', 'Colmar', 'Cholet'
];

function isValid(l) {
  return l
    && typeof l.id === 'string'
    && Number.isFinite(l.price) && l.price > 0
    && Number.isFinite(l.lat) && Number.isFinite(l.lon);
  // photos optionnelles : DVF n'a pas de vraies photos d'annonce.
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/*
 * Plafonne la part d'Île-de-France à `maxRatio` du pool final (défaut 30 %).
 * On garde toutes les annonces hors-IDF et on échantillonne les franciliennes
 * pour que idf / (idf + autres) <= maxRatio.
 */
function capIdf(list, maxRatio) {
  const idf = list.filter(isIdf);
  const other = list.filter((l) => !isIdf(l));
  if (idf.length === 0 || maxRatio >= 1) return shuffle(list);
  // idf <= maxRatio * (idf + other)  ⇔  idf <= maxRatio/(1-maxRatio) * other
  const maxIdf = Math.floor((maxRatio / (1 - maxRatio)) * other.length);
  const keptIdf = shuffle(idf).slice(0, maxIdf);
  console.log(`[cap-idf] IDF ${idf.length} → ${keptIdf.length} gardées (plafond ${Math.round(maxRatio * 100)}%), hors-IDF ${other.length}`);
  return shuffle(other.concat(keptIdf));
}

async function collect() {
  const provider = (process.env.PROVIDER || 'bienici').toLowerCase();
  const limit = Number(process.env.FETCH_LIMIT || 400);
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
  console.log("Provider : Bien'ici — vraies annonces avec photos + DPE");
  // On collecte large (zone par zone) puis on plafonne l'IDF et on coupe à FETCH_LIMIT.
  return fetchFromBienici({
    limit: Math.round(limit * 2.5), // sur-échantillonne pour absorber le plafond IDF
    cities: CITIES,
    pagesPerZone: Number(process.env.BIENICI_PAGES_PER_ZONE || 2),
    perPage: Number(process.env.BIENICI_PER_PAGE || 30)
  });
}

async function main() {
  const provider = (process.env.PROVIDER || 'bienici').toLowerCase();
  const target = Number(process.env.FETCH_LIMIT || 400);
  const idfMaxRatio = Number(process.env.IDF_MAX_RATIO || 0.30);

  const raw = await collect();
  let clean = (Array.isArray(raw) ? raw : []).filter(isValid);

  // Le plafond IDF ne concerne que les vraies localisations (Bien'ici).
  if (provider === 'bienici') clean = capIdf(clean, idfMaxRatio);
  clean = clean.slice(0, target);

  if (clean.length === 0) throw new Error('Aucune annonce valide récupérée — fichier non écrit.');

  const idfCount = clean.filter(isIdf).length;
  const withDpe = clean.filter((l) => l.dpe).length;
  fs.writeFileSync(OUT, JSON.stringify(clean, null, 2), 'utf8');
  console.log(`✓ ${clean.length} annonce(s) écrites dans ${OUT}`);
  console.log(`  · Île-de-France : ${idfCount} (${Math.round(idfCount / clean.length * 100)}%)`);
  console.log(`  · avec DPE : ${withDpe} (${Math.round(withDpe / clean.length * 100)}%)`);
}

main().catch((e) => {
  console.error('✗ Échec :', e.message);
  console.error('  Le jeu reste fonctionnel via data/listings.json existant.');
  process.exit(1);
});
