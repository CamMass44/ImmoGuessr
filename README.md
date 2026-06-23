# ImmoGuessr

Jeu multijoueur en ligne : **devine le prix de vente d'annonces immobilières françaises**.
Inspiré de RentGuessr. On rejoint une **session privée avec un code**, on observe une annonce
(photos + position sur une carte de France + caractéristiques + texte optionnel), on estime le
prix, puis révélation et **classement** au plus précis.

## Lancer en local

```bash
cd immoguessr
npm install
npm start
```

Ouvre http://localhost:3000 dans deux onglets pour tester à plusieurs.
Le jeu fonctionne immédiatement avec un **jeu de données d'exemple** (`data/listings.sample.json`),
sans aucune clé d'API.

Pour jouer avec de **vraies annonces avec photos** (gratuit, aucune clé) :

```bash
npm run fetch   # collecte ~1200 annonces Bien'ici (photos + DPE, par métropole) -> data/listings.json
npm start
```

## Source des données (cache local)

Le moteur lit **toujours** un pool local normalisé :

- `data/listings.json` si présent (vraies annonces — non commité, dans `.gitignore`)
- sinon `data/listings.sample.json` (seed d'exemple, images placeholder)

Chaque annonce respecte ce **schéma normalisé** :

```json
{ "id": "...", "price": 250000, "lat": 48.85, "lon": 2.35,
  "city": "Paris 11e", "postalCode": "75011", "surface": 42, "rooms": 2,
  "type": "Appartement", "dpe": "C", "ges": "B", "energyValue": 150,
  "description": "...", "photos": ["url", "..."], "sourceUrl": "https://..." }
```

`dpe` (classe énergie A–G), `ges` et `energyValue` (kWh/m²/an) sont **optionnels** :
fournis par Bien'ici, absents de DVF. Le DPE est affiché en jeu (badge coloré)
quand il est disponible.

### Remplir le pool (`npm run fetch`)

Le provider se choisit avec la variable `PROVIDER` (voir `.env.example`).

**Bien'ici (défaut) — vraies annonces AVEC photos + DPE, gratuit, sans clé.**
Utilise les endpoints JSON publics du front de bienici.com.

```bash
npm run fetch                 # ~1200 annonces (photos, prix, géo, DPE, description)
```

- Contient : prix affiché, photos (`file.bienici.com`), lat/lon (position
  approximative `blurInfo`), surface, pièces, type, ville, CP, **DPE**
  (`energyClassification`), GES, conso kWh, description, **`metro`** (métropole).
- Ne garde que les **Appartement/Maison** (exclut programmes neufs/parkings/terrains)
  et les annonces avec photo + position.
- **Collecte par métropole** : chaque ville-centre **et les communes de son
  agglo** sont résolues en zone via `suggest.json` (`zoneIdsByTypes.zoneIds`)
  puis paginées. Chaque annonce est étiquetée `metro` (ex. `"Nantes"`), ce qui
  permet de **filtrer une partie sur une seule métropole** (réglage de salon) et
  donne un pool géographiquement varié. **26 métropoles** sont proposées au
  filtre (≥ 12 annonces) ; la liste + communes est dans
  `scripts/fetch-listings.js` (`METROS`), enrichie par `EXTRA_CITIES` (villes
  qui alimentent seulement le mode « Toute la France »). Une requête peut
  préciser un département (`'Saint-Denis|93'`) pour lever les homonymies.
- **Dosage de Paris** : `PARIS_TARGET` (défaut **300**) fixe le nombre
  d'annonces franciliennes ; combiné à `FETCH_LIMIT` (défaut **1200**) ça donne
  une part Paris ≈ **21–25 %**. `IDF_MAX_RATIO` (défaut **0.30**) reste un plafond
  de sécurité sur les départements 75/77/78/91/92/93/94/95.
- Réglages : `FETCH_LIMIT`, `PARIS_TARGET`, `EXTRA_TARGET`, `IDF_MAX_RATIO`,
  `BIENICI_PER_PAGE`, `BIENICI_DELAY_MS`.
- ⚠️ **CGU** : ce endpoint n'est pas une API publique documentée. Usage
  **personnel / non commercial**, **faible volume**, **mis en cache** (le jeu ne
  l'appelle jamais en partie). Voir l'avertissement en tête de
  `server/providers/bienici.js`. Pour un usage commercial/à fort volume,
  privilégie une API sous licence (ex. Melo) ou DVF.

**DVF — open data officiel, gratuit, sans clé, mais SANS photos.**
Source : fichiers `geo-dvf` de data.gouv.fr (vraies **ventes** géolocalisées).

```bash
npm run fetch            # ~200 ventes réelles réparties sur 21 communes
```

- Contient : prix de vente, lat/lon, surface, pièces, type, adresse, commune, CP.
- ⚠️ **Pas de photos d'annonce** : DVF n'en fournit pas. On illustre chaque bien
  par une **carte statique Wikimedia** du lieu exact (image réelle, libre). Le
  client tolère l'absence ou l'échec de chargement d'une image.
- ⚠️ DVF **ne couvre pas** le Bas-Rhin (67), le Haut-Rhin (68) ni la Moselle (57)
  — livre foncier Alsace-Moselle. Ces communes renvoient 404 (ignorées proprement).
- Réglages : `DVF_YEAR`, `DVF_PER_COMMUNE`, `FETCH_LIMIT`. Communes dans
  `server/providers/dvf.js` (`COMMUNES`).

**Melo (optionnel) — pour de vraies photos d'annonce + prix affiché.**

```bash
PROVIDER=melo npm run fetch   # nécessite MELO_API_KEY
```

`server/providers/melo.js` est encore un **stub** : l'API Melo n'a pas pu être
vérifiée (endpoints, tier gratuit, format). À activer une fois la doc confirmée.

> La source est **enfichable** : le moteur de jeu ne dépend que du schéma normalisé.
> Pour ajouter un fournisseur, écris un module dans `server/providers/` et
> branche-le dans `scripts/fetch-listings.js` — aucun autre fichier à toucher.

## Architecture

```
server/
  index.js          serveur HTTP + Socket.io + static + /healthz
  rooms.js          salons (code, lobby, rejoin par token, hôte, TTL), boucle serveur
  game.js           flux de manche : round -> reveal -> classement, scoring
  listings.js       chargement du pool + vue « manche » (sans prix, anti-triche)
  providers/bienici.js fournisseur Bien'ici (vraies annonces + photos) — défaut
  providers/dvf.js     fournisseur DVF (open data, sans photos) — actif
  providers/melo.js    fournisseur Melo (normalise vers le schéma) — stub
scripts/
  fetch-listings.js    remplit data/listings.json (PROVIDER=bienici|dvf|melo)
client/
  index.html        écrans home / lobby / jeu / fin (carte Leaflet via CDN)
  js/state.js       état global + helpers (format €, curseur log)
  js/net.js         couche Socket.io + reconnexion
  js/ui.js          rendu, carrousel, carte, classements
  js/game.js        câblage des contrôles + minuteur
  style.css
data/
  listings.sample.json  seed d'exemple
```

### Scoring

Erreur relative `e = |estimation − prix| / prix`, points `= round(5000 · e^(−6·e))` :
estimation parfaite ≈ 5000, ±10 % ≈ 2700, ±50 % ≈ 250, pas d'estimation = 0. Cumulé sur la partie.

Bonus de jouabilité (voir `server/game.js`) :
- **Pile poil** : estimation à ≤ 5 % → **+1000** (badge 🎯 à la révélation).
- **Série** : manches gagnées d'affilée → bonus croissant (+250/cran, plafonné).

### Côté soirée

- **Ligne des estimations** à la révélation : tous les joueurs posés sur un axe
  de prix avec le vrai prix au milieu (le moment « ooooh »).
- **Superlatifs de fin** : 🎯 Sniper, 🤑 Le plus optimiste, 🐀 Le radin,
  💥 Complètement à côté, 🔥 Série la plus longue (`computeAwards`).
- **Avatars-emoji** choisis à l'accueil (au lieu de simples pastilles).
- **Contrôles hôte** en partie : ⏸ pause (gèle les minuteurs), ⏭ passer une
  annonce bancale, 🏠 retour au salon (`game:pause` / `game:skip` / `game:tolobby`).

## Anti-triche

Pendant la phase d'estimation, le serveur envoie l'annonce **sans le prix ni l'URL source**
(`listings.publicView`). Ils ne sont révélés qu'à la phase `reveal`.

## Déploiement (Render)

- Type : **Web Service** Node, racine du service = `immoguessr/`.
- Build : `npm install && npm run fetch` (génère `data/listings.json` avec de
  vraies annonces ; sans ça, le seed d'exemple est utilisé). Start : `npm start`.
- Variables d'env : `PORT` (fourni par Render), éventuellement `PROVIDER`
  (`bienici` par défaut), `FETCH_LIMIT`. `MELO_API_KEY` seulement si `PROVIDER=melo`.
- Health check : `/healthz`. Pool courant visible sur `/api/pool`.
