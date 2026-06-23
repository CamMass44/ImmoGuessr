'use strict';
/*
 * Remplit le cache local data/listings.json à partir d'un fournisseur.
 * C'est le SEUL point qui consomme une source externe : on l'exécute
 * ponctuellement (npm run fetch), jamais pendant une partie.
 *
 *   npm run fetch                 # Bien'ici : vraies annonces + photos + DPE, par métropole
 *   PROVIDER=dvf npm run fetch    # open data DVF (gratuit, sans photos)
 *   PROVIDER=melo npm run fetch   # via l'API Melo (nécessite MELO_API_KEY)
 *
 * Pour Bien'ici, la collecte est organisée par MÉTROPOLE (ville-centre + communes).
 * Chaque annonce est étiquetée `metro` (ex. "Nantes"), ce qui permet :
 *   - de filtrer une partie sur une seule métropole (réglage de salon) ;
 *   - de doser la part de Paris (≈ PARIS_TARGET) ;
 *   - de garantir un plafond Île-de-France (IDF_MAX_RATIO, sécurité).
 *
 * En cas d'échec, le fichier n'est pas écrit et le jeu continue de tourner
 * sur data/listings.json existant (ou data/listings.sample.json).
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { resolveZone, collectZone, fetchFromBienici } = require('../server/providers/bienici');
const { fetchFromDvf } = require('../server/providers/dvf');
const { fetchFromMelo } = require('../server/providers/melo');

const OUT = path.join(__dirname, '..', 'data', 'listings.json');

/* Départements d'Île-de-France (région parisienne), repérés par le code postal. */
const IDF_DEPTS = new Set(['75', '77', '78', '91', '92', '93', '94', '95']);
const isIdf = (l) => IDF_DEPTS.has(String(l.postalCode || '').slice(0, 2));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/*
 * Métropoles PROPOSÉES dans le réglage « ville » d'une partie.
 * `queries` = ville-centre + communes de la métropole (pour couvrir l'agglo,
 * pas seulement la commune). `target` = nombre d'annonces gardées pour la
 * métropole dans le pool final (dose les proportions).
 */
/*
 * Une requête peut préciser un département après « | » pour lever les homonymies
 * (ex. 'Saint-Denis|93' évite Saint-Denis de la Réunion).
 */
const PARIS_TARGET = Number(process.env.PARIS_TARGET || 300);
const METROS = [
  { name: 'Paris', pages: 3, target: PARIS_TARGET,
    queries: ['Paris|75', 'Boulogne-Billancourt|92', 'Saint-Denis|93', 'Montreuil|93', 'Versailles|78', 'Nanterre|92', 'Créteil|94'] },
  { name: 'Lyon', pages: 2, target: 40, queries: ['Lyon', 'Villeurbanne', 'Vénissieux', 'Caluire-et-Cuire'] },
  { name: 'Marseille', pages: 2, target: 40, queries: ['Marseille', 'Aubagne', 'La Ciotat'] },
  { name: 'Toulouse', pages: 2, target: 35, queries: ['Toulouse', 'Blagnac', 'Colomiers'] },
  { name: 'Nantes', pages: 2, target: 35, queries: ['Nantes', 'Saint-Herblain', 'Rezé', 'Saint-Sébastien-sur-Loire', 'Vertou'] },
  { name: 'Bordeaux', pages: 2, target: 35, queries: ['Bordeaux', 'Mérignac', 'Pessac', 'Talence'] },
  { name: 'Lille', pages: 2, target: 35, queries: ['Lille', 'Roubaix', 'Tourcoing', "Villeneuve-d'Ascq"] },
  { name: 'Nice', pages: 2, target: 35, queries: ['Nice', 'Cagnes-sur-Mer', 'Antibes'] },
  { name: 'Strasbourg', pages: 2, target: 35, queries: ['Strasbourg', 'Schiltigheim', 'Illkirch-Graffenstaden'] },
  { name: 'Rennes', pages: 2, target: 30, queries: ['Rennes', 'Cesson-Sévigné', 'Saint-Grégoire'] },
  { name: 'Montpellier', pages: 2, target: 30, queries: ['Montpellier', 'Lattes', 'Castelnau-le-Lez'] },
  { name: 'Grenoble', pages: 2, target: 30, queries: ['Grenoble', "Saint-Martin-d'Hères", 'Échirolles'] },
  { name: 'Rouen', pages: 2, target: 28, queries: ['Rouen', 'Sotteville-lès-Rouen', 'Le Grand-Quevilly'] },
  { name: 'Toulon', pages: 2, target: 28, queries: ['Toulon', 'La Seyne-sur-Mer', 'Hyères'] },
  { name: 'Nancy', pages: 2, target: 28, queries: ['Nancy', 'Vandœuvre-lès-Nancy', 'Laxou'] },
  { name: 'Tours', pages: 2, target: 25, queries: ['Tours', 'Joué-lès-Tours', 'Saint-Cyr-sur-Loire'] },
  // --- Nouvelles métropoles jouables ---
  { name: 'Aix-en-Provence', pages: 2, target: 28, queries: ['Aix-en-Provence', 'Gardanne', 'Bouc-Bel-Air'] },
  { name: 'Angers', pages: 2, target: 26, queries: ['Angers', 'Avrillé|49', 'Trélazé'] },
  { name: 'Clermont-Ferrand', pages: 2, target: 26, queries: ['Clermont-Ferrand', 'Aubière', "Cournon-d'Auvergne"] },
  { name: 'Dijon', pages: 2, target: 26, queries: ['Dijon', 'Chenôve', 'Talant'] },
  { name: 'Le Havre', pages: 2, target: 24, queries: ['Le Havre', 'Montivilliers', 'Harfleur'] },
  { name: 'Reims', pages: 2, target: 26, queries: ['Reims', 'Tinqueux', 'Bétheny'] },
  { name: 'Metz', pages: 2, target: 24, queries: ['Metz', 'Montigny-lès-Metz', 'Woippy'] },
  { name: 'Caen', pages: 2, target: 24, queries: ['Caen', 'Hérouville-Saint-Clair', 'Mondeville|14'] },
  { name: 'Saint-Étienne', pages: 2, target: 26, queries: ['Saint-Étienne', 'Saint-Chamond', 'Firminy'] },
  { name: 'Avignon', pages: 2, target: 24, queries: ['Avignon', 'Le Pontet', 'Sorgues'] }
];

/* Villes supplémentaires (non proposées au filtre) — pour la variété nationale
 * du mode « Toute la France ». Étiquetées avec leur propre nom. */
const EXTRA_CITIES = [
  'Amiens', 'Limoges', 'Perpignan', 'Besançon', 'Pau', 'La Rochelle', 'Annecy',
  'Mulhouse', 'Nîmes', 'Orléans', 'Brest', 'Le Mans', 'Bayonne', 'Quimper',
  'Vannes', 'Valence|26', 'Chambéry', 'Lorient', 'Béziers', 'Troyes', 'Niort',
  'Colmar', 'Saint-Nazaire', 'Bourges', 'Tarbes', 'Angoulême', 'Dunkerque',
  'Laval|53', 'Cholet', 'La Roche-sur-Yon', 'Roanne', 'Châteauroux', 'Albi',
  'Montauban', 'Calais', 'Belfort', 'Chartres', 'Narbonne'
];
const EXTRA_TARGET = Number(process.env.EXTRA_TARGET || 10);

function isValid(l) {
  return l
    && typeof l.id === 'string'
    && Number.isFinite(l.price) && l.price > 0
    && Number.isFinite(l.lat) && Number.isFinite(l.lon);
}

/* Plafonne la part d'Île-de-France à `maxRatio` du pool final (sécurité). */
function capIdf(list, maxRatio) {
  const idf = list.filter(isIdf);
  const other = list.filter((l) => !isIdf(l));
  if (idf.length === 0 || maxRatio >= 1) return list;
  const maxIdf = Math.floor((maxRatio / (1 - maxRatio)) * other.length);
  if (idf.length <= maxIdf) return list;
  const keptIdf = shuffle(idf.slice()).slice(0, maxIdf);
  console.log(`[cap-idf] IDF ${idf.length} → ${keptIdf.length} (plafond ${Math.round(maxRatio * 100)}%)`);
  return other.concat(keptIdf);
}

/* Collecte un groupe de requêtes (une métropole ou une ville), étiquette et
 * dédoublonne contre `seen`, puis garde jusqu'à `target` annonces. */
async function collectGroup({ name, queries, pages, target }, seen, opts) {
  const bucket = [];
  for (const q of queries) {
    if (bucket.length >= target * 2.5) break; // assez de candidats pour cette métropole
    const [qName, dept] = String(q).split('|'); // "Ville|dept" → désambiguïsation
    const zone = await resolveZone(qName, opts.timeoutMs, dept);
    if (!zone) { console.warn(`[bienici] zone introuvable : ${q}`); continue; }
    const ads = await collectZone(zone, { pages, perPage: opts.perPage, timeoutMs: opts.timeoutMs, delayMs: opts.delayMs });
    for (const l of ads) {
      if (seen.has(l.id)) continue;
      seen.add(l.id);
      l.metro = name;            // étiquette de métropole
      bucket.push(l);
    }
  }
  const kept = shuffle(bucket).slice(0, target);
  console.log(`[metro] ${name} → ${kept.length}/${bucket.length} gardées`);
  return kept;
}

async function collectBienici() {
  const opts = {
    perPage: Number(process.env.BIENICI_PER_PAGE || 30),
    timeoutMs: 30000,
    delayMs: Number(process.env.BIENICI_DELAY_MS || 450)
  };
  const seen = new Set();
  let all = [];

  for (const m of METROS) {
    all = all.concat(await collectGroup(m, seen, opts));
  }
  for (const city of EXTRA_CITIES) {
    const name = String(city).split('|')[0]; // étiquette sans le suffixe de département
    all = all.concat(await collectGroup(
      { name, queries: [city], pages: 1, target: EXTRA_TARGET }, seen, opts));
  }
  return all;
}

async function collect() {
  const provider = (process.env.PROVIDER || 'bienici').toLowerCase();
  const limit = Number(process.env.FETCH_LIMIT || 1200);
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
  console.log("Provider : Bien'ici — vraies annonces avec photos + DPE, par métropole");
  return collectBienici();
}

async function main() {
  const provider = (process.env.PROVIDER || 'bienici').toLowerCase();
  const limit = Number(process.env.FETCH_LIMIT || 1200);
  const idfMaxRatio = Number(process.env.IDF_MAX_RATIO || 0.30);

  const raw = await collect();
  let clean = (Array.isArray(raw) ? raw : []).filter(isValid);

  if (provider === 'bienici') clean = capIdf(clean, idfMaxRatio);
  clean = shuffle(clean).slice(0, limit);

  if (clean.length === 0) throw new Error('Aucune annonce valide récupérée — fichier non écrit.');

  const idfCount = clean.filter(isIdf).length;
  const withDpe = clean.filter((l) => l.dpe).length;
  const byMetro = {};
  for (const l of clean) { const k = l.metro || '—'; byMetro[k] = (byMetro[k] || 0) + 1; }

  fs.writeFileSync(OUT, JSON.stringify(clean, null, 2), 'utf8');
  console.log(`✓ ${clean.length} annonce(s) écrites dans ${OUT}`);
  console.log(`  · Île-de-France : ${idfCount} (${Math.round(idfCount / clean.length * 100)}%)`);
  console.log(`  · avec DPE : ${withDpe} (${Math.round(withDpe / clean.length * 100)}%)`);
  console.log('  · par métropole :', Object.entries(byMetro).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}:${n}`).join(' '));
}

main().catch((e) => {
  console.error('✗ Échec :', e.message);
  console.error('  Le jeu reste fonctionnel via data/listings.json existant.');
  process.exit(1);
});
