"use strict";
/**
 * test-imagerie.js — bascule Planet ↔ Sentinel-2, alertes de fonctionnement et avis des utilisateurs (v9.4).
 *   node test/test-imagerie.js
 * Aucun appel réel à Planet ni à Vertea : le moteur satellite pointe vers une adresse fermée.
 */
const assert = require("assert");
const path = require("path");
const IMG = require("../lib/imagerie");
const { startServer, cookieOf, createRunner } = require("./harness");

const ROOT = path.join(__dirname, "..");
const ADMIN = "admin@img.ci", ADMIN_CODE = "code-img";
const ZONE = { polygon: [[-5.28, 6.82], [-5.279, 6.82], [-5.279, 6.821], [-5.28, 6.821]] };

async function main() {
  const t = createRunner("Terravive — images satellite, alertes, avis");

  t.section("Bascule Planet ↔ Sentinel-2 (module)");
  await t.test("zone → GeoJSON fermé, dans l'ordre [lng, lat]", async () => {
    const g = IMG.zoneToGeojson(ZONE);
    assert.strictEqual(g.type, "Polygon");
    assert.deepStrictEqual(g.coordinates[0][0], g.coordinates[0][g.coordinates[0].length - 1]);
    assert.deepStrictEqual(IMG.zoneToGeojson({ bbox: [1, 2, 3, 4] }).coordinates[0][2], [3, 4]);
  });
  await t.test("recherche Planet : PSScene, zone, date, nuages ≤ 20 %", async () => {
    const b = IMG.planetSearchBody(ZONE, { now: Date.parse("2027-01-15T00:00:00Z"), days: 30 });
    assert.deepStrictEqual(b.item_types, ["PSScene"]);
    const types = b.filter.config.map((c) => c.type);
    assert.deepStrictEqual(types, ["GeometryFilter", "DateRangeFilter", "RangeFilter", "PermissionFilter"]);
    assert.strictEqual(b.filter.config[1].config.gte, "2026-12-16T00:00:00.000Z");
    assert.strictEqual(b.filter.config[2].config.lte, 0.2);
  });
  await t.test("choix de l'image : la plus récente", async () => {
    const s = IMG.pickPlanetScene({ features: [
      { id: "a", properties: { acquired: "2027-01-02T10:00:00Z", cloud_cover: 0.1 } },
      { id: "b", properties: { acquired: "2027-01-09T10:00:00Z", cloud_cover: 0.05, clear_percent: 95, pixel_resolution: 3 } }] });
    assert.strictEqual(s.id, "b"); assert.strictEqual(s.cloud_pct, 5); assert.strictEqual(s.resolution_m, 3);
    assert.strictEqual(IMG.pickPlanetScene({ features: [] }), null);
  });
  await t.test("Planet bloqué (403) → bascule sur Sentinel-2, Planet mis au repos, alerte", async () => {
    let clock = 1e12; const alerts = [];
    const sw = IMG.createSwitch({ configured: { planet: true, sentinel2: true }, preferred: "planet", now: () => clock });
    const r = await sw.run({ planet: async () => ({ ok: false, status: 403 }), sentinel2: async () => ({ ok: true, data: { tile_url: "s2" } }) }, (src) => alerts.push(src));
    assert.ok(r.ok); assert.strictEqual(r.source, "sentinel2"); assert.strictEqual(r.switched, true);
    assert.deepStrictEqual(alerts, ["planet"]);
    assert.deepStrictEqual(sw.order(), ["sentinel2"], "Planet doit être au repos");
    clock += 61 * 60 * 1000;
    assert.deepStrictEqual(sw.order(), ["planet", "sentinel2"], "Planet revient après le repos");
  });
  await t.test("dans l'autre sens : Sentinel-2 préféré en panne → Planet", async () => {
    const sw = IMG.createSwitch({ configured: { planet: true, sentinel2: true }, preferred: "sentinel2" });
    const r = await sw.run({ sentinel2: async () => ({ ok: false, status: 0 }), planet: async () => ({ ok: true, data: { tile_url: "pl" } }) });
    assert.strictEqual(r.source, "planet"); assert.strictEqual(r.switched, true);
  });
  await t.test("« aucune image récente » n'est pas une panne : pas de mise au repos", async () => {
    const sw = IMG.createSwitch({ configured: { planet: true, sentinel2: true }, preferred: "planet" });
    const r = await sw.run({ planet: async () => ({ ok: false, empty: true, status: 200 }), sentinel2: async () => ({ ok: true, data: {} }) });
    assert.strictEqual(r.source, "sentinel2");
    assert.deepStrictEqual(sw.order(), ["planet", "sentinel2"]);
  });
  await t.test("sans clé Planet, seule Sentinel-2 est proposée", async () => {
    const sw = IMG.createSwitch({ configured: { planet: false, sentinel2: true } });
    assert.strictEqual(sw.state.preferred, "sentinel2"); assert.deepStrictEqual(sw.order(), ["sentinel2"]);
  });

  const srv = await startServer(ROOT, { ADMIN_EMAILS: ADMIN, ADMIN_CODE, VERTEA_URL: "http://127.0.0.1:9", FEEDBACK_DAYS: "0" });
  const { req } = srv;
  const reg = async (email, ip) => cookieOf(await req("POST", "/api/auth/register", { json: { email, password: "secret123", name: "T" }, ip }));
  try {
    const farmer = await reg("f@img.ci", "10.7.0.1");
    await reg(ADMIN, "10.7.0.2");
    const adm = cookieOf(await req("POST", "/api/auth/login", { json: { email: ADMIN, password: "secret123", as: "admin", code: ADMIN_CODE }, ip: "10.7.0.2" }));

    t.section("Image satellite (serveur)");
    await t.test("/api/sat/image exige une connexion", async () => {
      assert.strictEqual((await req("POST", "/api/sat/image", { json: ZONE })).status, 401);
    });
    await t.test("aucune source disponible → message clair (503) avec les raisons", async () => {
      const r = await req("POST", "/api/sat/image", { json: ZONE, cookie: farmer });
      assert.strictEqual(r.status, 503, "statut " + r.status);
      assert.ok(Array.isArray(r.json.tried) && r.json.tried.length >= 1);
    });
    await t.test("la tuile Planet est fermée sans connexion et sans clé", async () => {
      assert.strictEqual((await req("GET", "/api/sat/planet-tile/20270101_000000_00_0000/15/1/1.png")).status, 401);
      assert.strictEqual((await req("GET", "/api/sat/planet-tile/20270101_000000_00_0000/15/1/1.png", { cookie: farmer })).status, 404);
      assert.strictEqual((await req("GET", "/api/sat/planet-tile/..%2f..%2fx/1/1/1.png", { cookie: farmer })).status, 404);
    });

    t.section("Alertes de fonctionnement");
    await t.test("la panne du moteur satellite crée une alerte dans la cloche de l'administrateur", async () => {
      await new Promise((r) => setTimeout(r, 300));
      const n = await req("GET", "/api/quality/notifications", { cookie: adm });
      assert.strictEqual(n.status, 200);
      assert.ok(n.json.notifications.some((x) => /Images satellite/.test(x.message) && x.type === "echec"), JSON.stringify(n.json.notifications).slice(0, 300));
    });
    await t.test("une seule alerte par type et par heure (pas de spam)", async () => {
      await req("POST", "/api/sat/image", { json: ZONE, cookie: farmer });
      await new Promise((r) => setTimeout(r, 300));
      const n = await req("GET", "/api/quality/notifications", { cookie: adm });
      assert.strictEqual(n.json.notifications.filter((x) => /Images satellite : Sentinel-2/.test(x.message)).length, 1);
    });
    await t.test("l'administrateur choisit la source préférée ; un cultivateur ne peut pas", async () => {
      assert.strictEqual((await req("POST", "/api/quality/imagerie", { json: { preferred: "planet" }, cookie: farmer })).status, 403);
      const r = await req("POST", "/api/quality/imagerie", { json: { preferred: "planet", reset: true }, cookie: adm });
      assert.strictEqual(r.status, 200);
      assert.ok(r.json.sources.find((s) => s.source === "planet").preferred);
      assert.strictEqual((await req("POST", "/api/quality/imagerie", { json: { preferred: "pirate" }, cookie: adm })).status, 400);
    });

    t.section("Avis des utilisateurs");
    await t.test("le questionnaire est proposé (FEEDBACK_DAYS=0 en test)", async () => {
      const r = await req("GET", "/api/feedback/due", { cookie: farmer });
      assert.strictEqual(r.json.due, true);
    });
    await t.test("réponses invalides ignorées, réponse vide refusée", async () => {
      assert.strictEqual((await req("POST", "/api/feedback", { json: { ease: "<script>", useful: 9 }, cookie: farmer })).status, 400);
    });
    await t.test("un avis s'enregistre, puis n'est plus redemandé avant un mois", async () => {
      const r = await req("POST", "/api/feedback", { json: { ease: "difficile", useful: 2, price: "moins_1000", comment: "Le carnet est compliqué", page: "tableau" }, cookie: farmer });
      assert.strictEqual(r.status, 200, JSON.stringify(r.json));
      assert.strictEqual((await req("GET", "/api/feedback/due", { cookie: farmer })).json.due, false);
    });
    await t.test("l'administrateur voit le résumé ; un cultivateur non", async () => {
      assert.strictEqual((await req("GET", "/api/quality/feedback", { cookie: farmer })).status, 403);
      const r = await req("GET", "/api/quality/feedback", { cookie: adm });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.total, 1); assert.strictEqual(r.json.ease.difficile, 1); assert.strictEqual(r.json.price.moins_1000, 1);
      assert.strictEqual(r.json.recent[0].comment, "Le carnet est compliqué");
    });
    await t.test("un avis « difficile » prévient l'administrateur", async () => {
      await new Promise((r) => setTimeout(r, 300));
      const n = await req("GET", "/api/quality/notifications", { cookie: adm });
      assert.ok(n.json.notifications.some((x) => /Avis d'utilisateur/.test(x.message)));
    });
    await t.test("l'onglet Maintenance montre les deux sources satellite", async () => {
      const r = await req("GET", "/api/quality/maintenance", { cookie: adm });
      assert.ok(Array.isArray(r.json.imagerie) && r.json.imagerie.length === 2);
      assert.strictEqual(r.json.config["Images Planet (PLANET_API_KEY)"], false);
    });
    t.section("Fonds de carte relayés");
    await t.test("seules les adresses de tuiles valides sont acceptées", async () => {
      assert.strictEqual((await req("GET", "/api/basemap/google/1/0/0")).status, 404);
      assert.strictEqual((await req("GET", "/api/basemap/esri/2/9/0")).status, 404, "x hors de la grille");
      assert.strictEqual((await req("GET", "/api/basemap/esri/25/0/0")).status, 404, "zoom trop grand");
      assert.strictEqual((await req("GET", "/api/basemap/esri/..%2f..%2fetc/0/0")).status, 404);
    });
    await t.test("relais Sentinel-2 : connexion exigée, seules les adresses Earth Engine acceptées", async () => {
      const ok = encodeURIComponent("https://earthengine.googleapis.com/v1/projects/p1/maps/abc-123/tiles/{z}/{x}/{y}");
      assert.strictEqual((await req("GET", "/api/sat/ee-tile/3/4/3?t=" + ok)).status, 401);
      assert.strictEqual((await req("GET", "/api/sat/ee-tile/3/4/3?t=" + encodeURIComponent("https://evil.example/{z}/{x}/{y}"), { cookie: farmer })).status, 404);
      assert.strictEqual((await req("GET", "/api/sat/ee-tile/3/4/3?t=" + encodeURIComponent("http://169.254.169.254/latest/{z}/{x}/{y}"), { cookie: farmer })).status, 404);
      const r = await req("GET", "/api/sat/ee-tile/3/4/3?t=" + ok, { cookie: farmer });
      assert.ok(r.status === 502 || r.status === 404 || r.status === 200, "statut " + r.status);
    });
    await t.test("une tuile valide est servie (ou 502 si le fournisseur est injoignable), jamais une erreur 500", async () => {
      const r = await req("GET", "/api/basemap/osm/3/4/3");
      assert.ok(r.status === 200 || r.status === 502, "statut " + r.status);
    });
    await t.test("le serveur tourne toujours", async () => { assert.ok(srv.alive()); });
  } finally { await srv.stop(); }

  // ---- Faux serveur Planet : vérifie le chemin « Planet fonctionne » de bout en bout ----
  const http = require("http");
  const seen = { auth: [], body: null };
  const fake = http.createServer((rq, rs) => {
    seen.auth.push(rq.headers.authorization || "");
    let b = ""; rq.on("data", (c) => (b += c)); rq.on("end", () => {
      if (rq.url.startsWith("/data/v1/quick-search")) {
        seen.body = JSON.parse(b || "{}"); seen.sort = decodeURIComponent(rq.url.split("_sort=")[1] || "");
        rs.writeHead(200, { "content-type": "application/json" });
        return rs.end(JSON.stringify({ features: [{ id: "20270110_101010_11_2222", properties: { acquired: "2027-01-10T10:10:10Z", cloud_cover: 0.03, pixel_resolution: 3 } }] }));
      }
      if (rq.url.startsWith("/tiles/") && !/api_key=cle-planet-de-test/.test(rq.url)) { rs.writeHead(401); return rs.end(); }
      if (rq.url.startsWith("/tiles/")) { rs.writeHead(200, { "content-type": "image/png" }); return rs.end(Buffer.from([137, 80, 78, 71])); }
      rs.writeHead(404); rs.end();
    });
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const fp = fake.address().port;
  const srv2 = await startServer(ROOT, { VERTEA_URL: "http://127.0.0.1:9", PLANET_API_KEY: "cle-planet-de-test", PLANET_API_URL: "http://127.0.0.1:" + fp + "/data/v1", PLANET_TILE_URL: "http://127.0.0.1:" + fp + "/tiles/{id}/{z}/{x}/{y}.png" });
  try {
    t.section("Planet fonctionne (faux serveur Planet)");
    const c = cookieOf(await srv2.req("POST", "/api/auth/register", { json: { email: "p@img.ci", password: "secret123", name: "P" }, ip: "10.7.1.1" }));
    let img;
    await t.test("Planet est utilisé en premier, avec la bonne recherche et l'en-tête « api-key »", async () => {
      img = await srv2.req("POST", "/api/sat/image", { json: ZONE, cookie: c });
      assert.strictEqual(img.status, 200, JSON.stringify(img.json));
      assert.strictEqual(img.json.source, "planet"); assert.strictEqual(img.json.switched, false);
      assert.strictEqual(img.json.date, "2027-01-10");
      assert.strictEqual(seen.auth[0], "api-key cle-planet-de-test");
      assert.strictEqual(seen.sort, "acquired desc");
      assert.deepStrictEqual(seen.body.item_types, ["PSScene"]);
      assert.ok(!JSON.stringify(img.json).includes("cle-planet-de-test"), "la clé Planet ne doit jamais partir vers le navigateur");
    });
    await t.test("les tuiles Planet passent par le serveur (clé jamais exposée)", async () => {
      const u = img.json.tile_url.replace("{z}", "15").replace("{x}", "16000").replace("{y}", "15000");
      const r = await srv2.req("GET", u, { cookie: c });
      assert.strictEqual(r.status, 200); assert.strictEqual(r.headers["content-type"], "image/png");
    });
    await t.test("Planet coupé en cours de route → la tuile échoue et Planet est mis au repos", async () => {
      await new Promise((r) => fake.close(r));
      const u = img.json.tile_url.replace("{z}", "15").replace("{x}", "16001").replace("{y}", "15000");
      assert.strictEqual((await srv2.req("GET", u, { cookie: c })).status, 502);
      const again = await srv2.req("POST", "/api/sat/image", { json: ZONE, cookie: c });
      assert.ok(again.status === 503 && again.json.tried.every((x) => x.source !== "planet"), "Planet au repos ne doit plus être sollicité : " + JSON.stringify(again.json));
    });
  } finally { await srv2.stop(); try { fake.close(); } catch (e) {} }
  process.exit(t.summary() ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
