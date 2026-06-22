'use strict';
/*
 * Fournisseur Bien'ici — vraies annonces de vente AVEC photos (et DPE).
 * Utilise deux endpoints JSON publics du front de bienici.com (sans auth) :
 *   - https://res.bienici.com/suggest.json?q=<ville>   → résout une ville en zoneIds
 *   - https://www.bienici.com/realEstateAds.json?filters={...}  → les annonces
 *
 * La recherche peut être ciblée par ZONE (ville) via
 *   filters.zoneIdsByTypes = { zoneIds: ['-120965'] }
 * ce qui permet de bâtir un pool géographiquement varié (sinon la recherche
 * « France » par pertinence est très déséquilibrée vers l'Île-de-France).
 *
 * ⚠️ AVERTISSEMENT : ces endpoints ne sont pas une API publique documentée ;
 * leur usage relève des CGU de Bien'ici. On les cantonne à une COLLECTE
 * PONCTUELLE, à FAIBLE VOLUME, MISE EN CACHE localement (usage personnel /
 * non commercial). Le jeu ne contacte jamais ce service en cours de partie :
 * il rejoue data/listings.json. Sois respectueux (pagination limitée + délai).
 *
 * Sortie : schéma normalisé attendu par server/listings.js.
 */

const ENDPOINT = 'https://www.bienici.com/realEstateAds.json';
const SUGGEST = 'https://res.bienici.com/suggest.json';

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'fr-FR,fr;q=0.9',
  'Referer': 'https://www.bienici.com/recherche/achat/france'
};

const TYPE_FR = { flat: 'Appartement', house: 'Maison' };
const DPE_RE = /^[A-G]$/; // lettre de classe énergie / GES valide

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
  const dpe = DPE_RE.test(String(ad.energyClassification || '')) ? ad.energyClassification : null;
  const ges = DPE_RE.test(String(ad.greenhouseGazClassification || '')) ? ad.greenhouseGazClassification : null;
  const energyValue = Number.isFinite(Number(ad.energyValue)) ? Math.round(Number(ad.energyValue)) : null;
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
    dpe,                 // lettre A–G (ou null si non renseigné)
    ges,                 // lettre A–G du GES (émissions) ou null
    energyValue,         // consommation en kWh/m²/an (ou null)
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

/* Résout un nom de ville en zone Bien'ici (zoneId) via l'autocomplétion géo. */
async function resolveZone(query, timeoutMs) {
  const url = `${SUGGEST}?q=${encodeURIComponent(query)}`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
    if (!res.ok) { console.warn(`[bienici] suggest "${query}" → HTTP ${res.status}`); return null; }
    const arr = await res.json();
    if (!Array.isArray(arr) || arr.length === 0) return null;
    const hit = arr.find((r) => r.type === 'city' && r.zoneIds && r.zoneIds.length) || arr[0];
    const zoneId = hit && hit.zoneIds && hit.zoneIds[0];
    return zoneId ? { name: hit.name || query, zoneId: String(zoneId) } : null;
  } catch (e) {
    console.warn(`[bienici] suggest "${query}" → ${e.message}`);
    return null;
  } finally { clearTimeout(t); }
}

async function fetchPage({ zoneId, page, perPage, timeoutMs }) {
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
  if (zoneId) filters.zoneIdsByTypes = { zoneIds: [zoneId] };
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
 * @param {object} opts {
 *   limit, perPage, timeoutMs, delayMs,
 *   cities,         // [string] : interroge zone par zone (pool varié) — recommandé
 *   pagesPerZone,   // pages par ville (defaut 2)
 *   pages           // si pas de cities : profondeur de la recherche « France »
 * }
 * @returns {Promise<Array>} annonces au schéma normalisé
 */
async function fetchFromBienici(opts = {}) {
  const limit = opts.limit || 300;
  const perPage = opts.perPage || 30;
  const timeoutMs = opts.timeoutMs || 30000;
  const delayMs = opts.delayMs != null ? opts.delayMs : 500;
  const cities = Array.isArray(opts.cities) && opts.cities.length ? opts.cities : null;
  const pagesPerZone = opts.pagesPerZone || 2;

  const seen = new Set();
  const out = [];

  async function harvest(zone, pages) {
    for (let p = 0; p < pages && out.length < limit; p++) {
      const ads = await fetchPage({ zoneId: zone && zone.zoneId, page: p, perPage, timeoutMs });
      if (ads.length === 0) break; // plus de résultats (ou bloqué)
      let kept = 0;
      for (const ad of ads) {
        const l = normalize(ad);
        if (seen.has(l.id) || !valid(l)) continue;
        seen.add(l.id);
        out.push(l);
        kept++;
      }
      console.log(`[bienici] ${zone ? zone.name : 'France'} p${p + 1}/${pages} → +${kept} (total ${out.length})`);
      await sleep(delayMs);
    }
  }

  if (cities) {
    for (const q of cities) {
      if (out.length >= limit) break;
      const zone = await resolveZone(q, timeoutMs);
      if (!zone) { console.warn(`[bienici] zone introuvable : ${q}`); continue; }
      await harvest(zone, pagesPerZone);
    }
  } else {
    await harvest(null, opts.pages || 12); // repli : recherche « France » par pertinence
  }

  return out.slice(0, limit);
}

module.exports = { fetchFromBienici, resolveZone };
