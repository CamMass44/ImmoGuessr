'use strict';
/*
 * Fournisseur Bien'ici — vraies annonces de vente AVEC photos.
 * Utilise l'endpoint JSON public du front de bienici.com (sans authentification) :
 *   https://www.bienici.com/realEstateAds.json?filters={...}
 *
 * ⚠️ AVERTISSEMENT : ce endpoint n'est pas une API publique documentée ; son
 * usage relève des CGU de Bien'ici. On le cantonne donc à une COLLECTE
 * PONCTUELLE, à FAIBLE VOLUME, MISE EN CACHE localement (usage personnel /
 * non commercial). Le jeu ne contacte jamais ce service en cours de partie :
 * il rejoue data/listings.json. Sois respectueux (pagination limitée + délai).
 *
 * Sortie : schéma normalisé attendu par server/listings.js.
 */

const ENDPOINT = 'https://www.bienici.com/realEstateAds.json';

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'fr-FR,fr;q=0.9',
  'Referer': 'https://www.bienici.com/recherche/achat/france'
};

const TYPE_FR = { flat: 'Appartement', house: 'Maison' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function clean(s, max) {
  return String(s == null ? '' : s)
    .replace(/<[^>]*>/g, ' ')                 // retire les balises HTML (<br>, etc.)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#?\w+;/g, ' ')                 // autres entités résiduelles
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalize(ad) {
  const pos = ad.blurInfo && ad.blurInfo.position;
  const lat = pos ? Number(pos.lat) : NaN;
  const lon = pos ? Number(pos.lon) : NaN;
  const photos = Array.isArray(ad.photos)
    ? ad.photos.map((p) => p && p.url).filter(Boolean).slice(0, 5)
    : [];
  const id = ad.id || ad.reference;
  return {
    id: `bienici-${id}`,
    price: Math.round(Number(ad.price)),
    lat, lon,
    city: ad.city || '',
    postalCode: String(ad.postalCode || ''),
    surface: ad.surfaceArea != null ? Math.round(Number(ad.surfaceArea)) : null,
    rooms: ad.roomsQuantity != null ? Number(ad.roomsQuantity) : null,
    type: TYPE_FR[ad.propertyType] || ad.propertyType || '',
    description: clean(ad.description || ad.title, 320),
    photos,
    sourceUrl: ad.reference ? `https://www.bienici.com/annonce/${id}` : ''
  };
}

function valid(l) {
  return (l.type === 'Appartement' || l.type === 'Maison') // exclut programmes neufs, parkings, terrains…
    && Number.isFinite(l.price) && l.price >= 20000 && l.price <= 2900000
    && Number.isFinite(l.lat) && Number.isFinite(l.lon)
    && l.photos.length > 0
    && Number.isFinite(l.surface) && l.surface >= 9 && l.surface <= 600
    && Number.isFinite(l.rooms) && l.rooms >= 1 && l.rooms <= 15;
}

async function fetchPage(page, perPage, timeoutMs) {
  const filters = {
    size: perPage,
    from: page * perPage,
    filterType: 'buy',
    propertyType: ['house', 'flat'],
    page: page + 1,
    sortBy: 'relevance',
    sortOrder: 'desc',
    onTheMarket: [true]
  };
  const url = `${ENDPOINT}?filters=${encodeURIComponent(JSON.stringify(filters))}`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
    if (!res.ok) { console.warn(`[bienici] page ${page} → HTTP ${res.status}`); return []; }
    const body = await res.json();
    return Array.isArray(body.realEstateAds) ? body.realEstateAds : [];
  } catch (e) {
    console.warn(`[bienici] page ${page} → ${e.message}`);
    return [];
  } finally { clearTimeout(t); }
}

/*
 * @param {object} opts { limit, pages, perPage, timeoutMs, delayMs }
 * @returns {Promise<Array>} annonces au schéma normalisé
 */
async function fetchFromBienici(opts = {}) {
  const limit = opts.limit || 200;
  const perPage = opts.perPage || 30;
  const pages = opts.pages || 12;
  const timeoutMs = opts.timeoutMs || 30000;
  const delayMs = opts.delayMs != null ? opts.delayMs : 600;

  const seen = new Set();
  const out = [];
  for (let p = 0; p < pages && out.length < limit; p++) {
    const ads = await fetchPage(p, perPage, timeoutMs);
    if (ads.length === 0) break; // plus de résultats (ou bloqué)
    let kept = 0;
    for (const ad of ads) {
      const l = normalize(ad);
      if (seen.has(l.id) || !valid(l)) continue;
      seen.add(l.id);
      out.push(l);
      kept++;
    }
    console.log(`[bienici] page ${p + 1}/${pages} → ${kept} annonce(s) retenue(s) (total ${out.length})`);
    if (p < pages - 1) await sleep(delayMs);
  }
  return out.slice(0, limit);
}

module.exports = { fetchFromBienici };
