'use strict';
/*
 * Fournisseur d'annonces : Melo (agrégateur d'annonces immobilières FR).
 *
 * STATUT : STUB. L'API Melo n'a pas encore pu être vérifiée (endpoints, tier
 * gratuit, schéma des réponses). Tant que ce n'est pas confirmé, fetchFromMelo
 * lève une erreur explicite. Le jeu fonctionne en attendant sur le seed local.
 *
 * Pour l'activer :
 *   1. Vérifier la doc Melo (base URL, auth, endpoint de recherche, champs).
 *   2. Renseigner BASE_URL et l'appel HTTP ci-dessous.
 *   3. Adapter normalize() au format réel des annonces renvoyées.
 *   4. Lancer `npm run fetch` pour générer data/listings.json.
 *
 * Le contrat de sortie est FIXE — quel que soit le fournisseur, on renvoie un
 * tableau d'objets au schéma normalisé attendu par server/listings.js.
 */

const BASE_URL = process.env.MELO_BASE_URL || 'https://api.notimo.io'; // À CONFIRMER

/* Convertit une annonce brute du fournisseur vers le schéma normalisé. */
function normalize(raw) {
  // À ADAPTER au format réel. Exemple de mapping défensif :
  const photos = []
    .concat(raw.pictures || raw.photos || raw.images || [])
    .map((p) => (typeof p === 'string' ? p : (p && (p.url || p.src))))
    .filter(Boolean);

  return {
    id: String(raw.id != null ? raw.id : raw.uuid),
    price: Number(raw.price),
    lat: Number(raw.lat != null ? raw.lat : (raw.location && raw.location.lat)),
    lon: Number(raw.lon != null ? raw.lon : (raw.location && raw.location.lng)),
    city: raw.city || (raw.location && raw.location.city) || '',
    postalCode: String(raw.postalCode || raw.zipcode || ''),
    surface: raw.surface != null ? Number(raw.surface) : null,
    rooms: raw.rooms != null ? Number(raw.rooms) : null,
    type: raw.propertyType || raw.type || '',
    description: raw.description || raw.title || '',
    photos,
    sourceUrl: raw.url || raw.sourceUrl || ''
  };
}

/*
 * Récupère un lot d'annonces normalisées.
 * @param {string} apiKey  clé Melo (process.env.MELO_API_KEY)
 * @param {object} filters { limit, type, minPrice, maxPrice, ... }
 * @returns {Promise<Array>} annonces au schéma normalisé
 */
async function fetchFromMelo(apiKey, filters = {}) {
  if (!apiKey) {
    throw new Error('MELO_API_KEY manquante — renseigne-la dans .env');
  }
  // ── STUB : décommenter et adapter une fois l'API vérifiée ──
  //
  // const limit = filters.limit || 200;
  // const url = new URL('/v1/properties', BASE_URL);
  // url.searchParams.set('limit', String(limit));
  // const res = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` } });
  // if (!res.ok) throw new Error(`Melo ${res.status}: ${await res.text()}`);
  // const body = await res.json();
  // const items = body.results || body.data || body.properties || [];
  // return items.map(normalize);
  //
  throw new Error(
    'Provider Melo non implémenté (API non vérifiée). ' +
    'Vois server/providers/melo.js et active fetchFromMelo une fois la doc confirmée.'
  );
}

module.exports = { fetchFromMelo, normalize, BASE_URL };
