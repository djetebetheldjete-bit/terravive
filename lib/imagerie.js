"use strict";
/**
 * imagerie.js — choix de la source d'images satellite, avec bascule automatique dans les deux sens.
 *
 *   - « planet »    : PlanetScope (~3,7 m, quasi quotidien), API Data de Planet, clé PLANET_API_KEY ;
 *   - « sentinel2 » : Sentinel-2 (10 m, ~5 jours), via le moteur Vertea (Google Earth Engine).
 *
 * On essaie d'abord la source préférée, puis l'autre si la première échoue. Une source qui refuse l'accès
 * (clé invalide, droits ou quota épuisés, trop de requêtes) ou qui tombe en panne est « mise au repos »
 * un moment : on ne la sollicite plus, on passe directement sur l'autre, et l'administrateur est prévenu.
 *
 * Références API Planet (vérifiées dans le SDK officiel « planet » 3.7, PyPI) :
 *   - authentification : en-tête « Authorization: api-key <clé> » ;
 *   - recherche : POST https://api.planet.com/data/v1/quick-search?_sort=acquired desc
 *     corps { item_types:["PSScene"], filter:{ type:"AndFilter", config:[GeometryFilter, DateRangeFilter, RangeFilter] } } ;
 *   - propriétés : acquired, cloud_cover (0–1), clear_percent, pixel_resolution.
 * À CONFIRMER avec la vraie clé : l'adresse des tuiles XYZ (PLANET_TILE_URL ci-dessous). Si elle ne répond pas,
 * la bascule vers Sentinel-2 s'applique d'elle-même.
 */

const PLANET_API = "https://api.planet.com/data/v1";
const PLANET_TILE_URL = "https://tiles.planet.com/data/v1/PSScene/{id}/{z}/{x}/{y}.png";
const SOURCES = ["planet", "sentinel2"];
const LABELS = { planet: "Planet (PlanetScope, ~3,7 m)", sentinel2: "Sentinel-2 (~10 m)" };

/** Zone Terravive ({bbox:[O,S,E,N]} ou {polygon:[[lng,lat],…]}) → géométrie GeoJSON. */
function zoneToGeojson(zone) {
  if (zone && Array.isArray(zone.polygon) && zone.polygon.length >= 3) {
    const ring = zone.polygon.map((p) => [Number(p[0]), Number(p[1])]);
    const a = ring[0], b = ring[ring.length - 1];
    if (a[0] !== b[0] || a[1] !== b[1]) ring.push([a[0], a[1]]);
    return { type: "Polygon", coordinates: [ring] };
  }
  if (zone && Array.isArray(zone.bbox) && zone.bbox.length === 4) {
    const [w, s, e, n] = zone.bbox.map(Number);
    return { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] };
  }
  return null;
}

/** Corps de la recherche Planet : images PlanetScope sur la zone, des `days` derniers jours, peu nuageuses. */
function planetSearchBody(zone, opts) {
  const o = Object.assign({ days: 45, maxCloud: 0.2, now: Date.now() }, opts || {});
  const geom = zoneToGeojson(zone);
  if (!geom) return null;
  return {
    item_types: ["PSScene"],
    filter: {
      type: "AndFilter",
      config: [
        { type: "GeometryFilter", field_name: "geometry", config: geom },
        { type: "DateRangeFilter", field_name: "acquired", config: { gte: new Date(o.now - o.days * 86400000).toISOString() } },
        { type: "RangeFilter", field_name: "cloud_cover", config: { lte: o.maxCloud } },
        // Seulement les images que notre compte a le droit d'afficher (sinon Planet les liste mais refuse les tuiles).
        { type: "PermissionFilter", config: ["assets:download"] }
      ]
    }
  };
}

/** Choisit la meilleure image parmi les résultats : la plus récente, puis la plus dégagée. */
function pickPlanetScene(json) {
  const feats = (json && Array.isArray(json.features)) ? json.features : [];
  const ok = feats.filter((f) => f && f.id && f.properties && f.properties.acquired);
  if (!ok.length) return null;
  ok.sort((a, b) => String(b.properties.acquired).localeCompare(String(a.properties.acquired)) || ((b.properties.clear_percent || 0) - (a.properties.clear_percent || 0)));
  const f = ok[0], p = f.properties;
  return {
    id: String(f.id),
    acquired: p.acquired,
    cloud_pct: typeof p.cloud_cover === "number" ? Math.round(p.cloud_cover * 100) : null,
    clear_pct: typeof p.clear_percent === "number" ? p.clear_percent : null,
    resolution_m: typeof p.pixel_resolution === "number" ? p.pixel_resolution : null
  };
}

/** Durée de « repos » d'une source après un échec, selon le type d'échec (ms). */
function cooldownFor(status) {
  if (status === 401 || status === 403) return 60 * 60 * 1000;  // accès refusé / essai terminé : 1 h
  if (status === 429) return 15 * 60 * 1000;                     // trop de requêtes : 15 min
  return 10 * 60 * 1000;                                         // panne, délai dépassé : 10 min
}
function failureReason(status) {
  if (status === 401) return "clé refusée";
  if (status === 403) return "accès refusé (droits, quota ou période d'essai)";
  if (status === 429) return "trop de requêtes";
  if (status === 404) return "service introuvable";
  if (status === 0) return "injoignable ou trop lent";
  return "erreur du service (HTTP " + status + ")";
}

/**
 * État partagé de la bascule.
 *   configured : { planet:bool, sentinel2:bool }
 *   preferred  : "planet" | "sentinel2"
 */
function createSwitch(opts) {
  const o = opts || {};
  const now = o.now || (() => Date.now());
  const state = {
    preferred: SOURCES.includes(o.preferred) ? o.preferred : (o.configured && o.configured.planet ? "planet" : "sentinel2"),
    configured: Object.assign({ planet: false, sentinel2: true }, o.configured || {}),
    downUntil: { planet: 0, sentinel2: 0 },
    lastError: { planet: null, sentinel2: null },
    lastOk: { planet: null, sentinel2: null }
  };
  function available(src) { return !!state.configured[src] && now() >= state.downUntil[src]; }
  /** Ordre d'essai : la préférée d'abord, l'autre ensuite ; une source au repos passe derrière (ou saute). */
  function order() {
    const other = state.preferred === "planet" ? "sentinel2" : "planet";
    return [state.preferred, other].filter(available);
  }
  function fail(src, status) {
    state.downUntil[src] = now() + cooldownFor(status);
    state.lastError[src] = { at: new Date(now()).toISOString(), status, reason: failureReason(status) };
  }
  function ok(src) { state.downUntil[src] = 0; state.lastOk[src] = new Date(now()).toISOString(); }
  function setPreferred(src) { if (SOURCES.includes(src)) state.preferred = src; return state.preferred; }
  function reset(src) { if (src) state.downUntil[src] = 0; else { state.downUntil.planet = 0; state.downUntil.sentinel2 = 0; } }
  function status() {
    const t = now();
    return SOURCES.map((s) => ({
      source: s, label: LABELS[s], configured: !!state.configured[s], preferred: state.preferred === s,
      resting: state.downUntil[s] > t, resting_until: state.downUntil[s] > t ? new Date(state.downUntil[s]).toISOString() : null,
      last_error: state.lastError[s], last_ok: state.lastOk[s]
    }));
  }

  /**
   * Lance `attempts[src]()` dans l'ordre jusqu'au premier succès.
   * Chaque tentative renvoie { ok:true, data } ou { ok:false, status }.
   * Résultat : { ok, source, data, switched, tried:[{source,reason}] }.
   */
  async function run(attempts, onFail) {
    const tried = [];
    const list = order();
    for (const src of list) {
      if (typeof attempts[src] !== "function") continue;
      let r;
      try { r = await attempts[src](); } catch (e) { r = { ok: false, status: 0 }; }
      if (r && r.ok) {
        ok(src);
        return { ok: true, source: src, label: LABELS[src], data: r.data, switched: src !== state.preferred, tried };
      }
      const status = r && typeof r.status === "number" ? r.status : 0;
      // « Aucune image récente sur la zone » n'est pas une panne : on passe à l'autre source sans mettre au repos.
      if (!(r && r.empty)) { fail(src, status); if (onFail) onFail(src, status, failureReason(status)); }
      tried.push({ source: src, reason: r && r.empty ? "aucune image récente et dégagée sur la parcelle" : failureReason(status) });
    }
    return { ok: false, tried, none: list.length === 0 };
  }

  return { state, order, fail, ok, run, setPreferred, reset, status, available };
}

module.exports = { PLANET_API, PLANET_TILE_URL, SOURCES, LABELS, zoneToGeojson, planetSearchBody, pickPlanetScene, cooldownFor, failureReason, createSwitch };
