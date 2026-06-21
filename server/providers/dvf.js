'use strict';
/*
 * Fournisseur DVF — Demandes de Valeurs Foncières (open data officiel).
 * Source : fichiers geo-dvf de data.gouv.fr (vrais prix de vente géolocalisés).
 *   https://files.data.gouv.fr/geo-dvf/latest/csv/{annee}/communes/{dep}/{insee}.csv
 *
 * 100 % gratuit et légal. Contient : valeur_fonciere, latitude, longitude,
 * type_local, surface_reelle_bati, nombre_pieces_principales, nom_commune,
 * code_postal, adresse… mais PAS de photos d'annonce.
 *
 * Comme DVF n'a pas de photos, on illustre chaque bien par des cartes
 * statiques Wikimedia (image réelle du lieu, libre). Le client tolère
 * l'absence ou l'échec de chargement des images.
 *
 * Sortie : schéma normalisé attendu par server/listings.js.
 */

const BASE = 'https://files.data.gouv.fr/geo-dvf/latest/csv';

/* Sélection de communes réparties sur la France (code INSEE + département). */
const COMMUNES = [
  { dep: '75', insee: '75111', name: 'Paris 11e' },
  { dep: '75', insee: '75118', name: 'Paris 18e' },
  { dep: '69', insee: '69383', name: 'Lyon 3e' },
  { dep: '13', insee: '13208', name: 'Marseille 8e' },
  { dep: '33', insee: '33063', name: 'Bordeaux' },
  { dep: '59', insee: '59350', name: 'Lille' },
  { dep: '44', insee: '44109', name: 'Nantes' },
  { dep: '31', insee: '31555', name: 'Toulouse' },
  { dep: '54', insee: '54395', name: 'Nancy' }, // NB : Bas-Rhin/Haut-Rhin/Moselle (67/68/57) absents de DVF (livre foncier Alsace-Moselle)
  { dep: '06', insee: '06088', name: 'Nice' },
  { dep: '35', insee: '35238', name: 'Rennes' },
  { dep: '34', insee: '34172', name: 'Montpellier' },
  { dep: '76', insee: '76351', name: 'Le Havre' },
  { dep: '51', insee: '51454', name: 'Reims' },
  { dep: '74', insee: '74010', name: 'Annecy' },
  { dep: '38', insee: '38185', name: 'Grenoble' },
  { dep: '21', insee: '21231', name: 'Dijon' },
  { dep: '37', insee: '37261', name: 'Tours' },
  { dep: '29', insee: '29019', name: 'Brest' },
  { dep: '63', insee: '63113', name: 'Clermont-Ferrand' },
  { dep: '24', insee: '24322', name: 'Périgueux' },
  { dep: '15', insee: '15014', name: 'Aurillac' }
];

/* ---- Parsing CSV (gère les champs entre guillemets) ---- */
function parseLine(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else {
      if (c === '"') q = true;
      else if (c === ',') { out.push(cur); cur = ''; }
      else cur += c;
    }
  }
  out.push(cur);
  return out;
}

function staticMaps(lat, lon) {
  const at = (zoom, w, h) =>
    `https://maps.wikimedia.org/img/osm-intl,${zoom},${lat.toFixed(5)},${lon.toFixed(5)},${w}x${h}.png`;
  return [at(16, 600, 400), at(13, 600, 400)];
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

async function fetchCsv(year, c, timeoutMs) {
  const url = `${BASE}/${year}/communes/${c.dep}/${c.insee}.csv`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok) { console.warn(`[dvf] ${c.name} (${c.insee}) → HTTP ${res.status}`); return []; }
    return parseCsv(await res.text());
  } catch (e) {
    console.warn(`[dvf] ${c.name} (${c.insee}) → ${e.message}`);
    return [];
  } finally { clearTimeout(t); }
}

function parseCsv(text) {
  const lines = text.split(/\r?\n/);
  if (lines.length < 2) return [];
  const head = parseLine(lines[0]);
  const idx = {};
  head.forEach((h, i) => { idx[h] = i; });
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const f = parseLine(lines[i]);
    rows.push({
      id_mutation: f[idx.id_mutation],
      date: f[idx.date_mutation],
      nature: f[idx.nature_mutation],
      price: Number(f[idx.valeur_fonciere]),
      numero: f[idx.adresse_numero],
      voie: f[idx.adresse_nom_voie],
      cp: f[idx.code_postal],
      commune: f[idx.nom_commune],
      type: f[idx.type_local],
      surface: Number(f[idx.surface_reelle_bati]),
      rooms: Number(f[idx.nombre_pieces_principales]),
      lon: Number(f[idx.longitude]),
      lat: Number(f[idx.latitude])
    });
  }
  return rows;
}

/* Une mutation = une vente. On ne garde que les ventes mono-bien (un seul
 * logement bâti dans la mutation), pour que prix ↔ surface soient cohérents. */
function cleanMutations(rows) {
  const byId = new Map();
  for (const r of rows) {
    if (!byId.has(r.id_mutation)) byId.set(r.id_mutation, []);
    byId.get(r.id_mutation).push(r);
  }
  const out = [];
  for (const group of byId.values()) {
    const built = group.filter((r) =>
      (r.type === 'Appartement' || r.type === 'Maison') && r.surface > 0);
    if (built.length !== 1) continue;          // ignore multi-lots / terrain+maison
    const r = built[0];
    if (r.nature !== 'Vente') continue;
    if (!Number.isFinite(r.price) || r.price < 15000 || r.price > 2500000) continue;
    if (!Number.isFinite(r.lat) || !Number.isFinite(r.lon)) continue;
    if (!(r.surface >= 9 && r.surface <= 400)) continue;
    if (!(r.rooms >= 1 && r.rooms <= 15)) continue;
    out.push(r);
  }
  return out;
}

function normalize(r, communeName) {
  const city = r.commune || communeName;
  const addr = [r.numero, (r.voie || '').trim()].filter(Boolean).join(' ');
  const desc = `${r.type} de ${r.surface} m², ${r.rooms} pièce${r.rooms > 1 ? 's' : ''}`
    + (addr ? `, ${addr.toLowerCase()}` : '')
    + ` à ${city} (${r.cp || ''}).`;
  return {
    id: `dvf-${r.id_mutation}`,
    price: Math.round(r.price),
    lat: r.lat,
    lon: r.lon,
    city,
    postalCode: r.cp || '',
    surface: r.surface,
    rooms: r.rooms,
    type: r.type,
    description: desc,
    photos: staticMaps(r.lat, r.lon),
    sourceUrl: `https://app.dvf.etalab.gouv.fr/?lat=${r.lat}&lon=${r.lon}`
  };
}

/*
 * @param {object} opts { year, perCommune, limit, timeoutMs }
 * @returns {Promise<Array>} annonces au schéma normalisé
 */
async function fetchFromDvf(opts = {}) {
  const year = opts.year || 2024;
  const perCommune = opts.perCommune || 8;
  const limit = opts.limit || 200;
  const timeoutMs = opts.timeoutMs || 30000;

  const all = [];
  for (const c of COMMUNES) {
    const rows = await fetchCsv(year, c, timeoutMs);
    if (rows.length === 0) continue;
    const clean = shuffle(cleanMutations(rows)).slice(0, perCommune);
    for (const r of clean) all.push(normalize(r, c.name));
    console.log(`[dvf] ${c.name} → ${clean.length} bien(s)`);
  }
  return shuffle(all).slice(0, limit);
}

module.exports = { fetchFromDvf, COMMUNES };
