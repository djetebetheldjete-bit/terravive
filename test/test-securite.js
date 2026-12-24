"use strict";
/**
 * test-securite.js — tests d'intrusion automatiques de Terravive.
 *
 *   node test/test-securite.js
 *
 * Rejoue, à chaque mise à jour, les attaques essayées lors de l'audit de sécurité
 * (décembre 2026) : accès sans connexion, accès aux données d'un autre compte,
 * routes d'administration, traversée de dossiers, caractère nul, requêtes forgées
 * depuis un autre site, contournement des limites anti-abus, fuite d'erreurs.
 * Serveur réel, données jetables, aucun accès à la production ni à l'IA.
 */
const assert = require("assert");
const path = require("path");
const { startServer, cookieOf, createRunner } = require("./harness");

const ROOT = path.join(__dirname, "..");
const ADMIN = "admin@secu.ci";
const ADMIN_CODE = "code-secu-de-test";
const ZONE = { polygon: [[5.36, -3.99], [5.3601, -3.99], [5.3601, -3.98985], [5.36, -3.98985]] };

async function main() {
  const t = createRunner("Terravive — tests d'intrusion (serveur réel, données jetables)");
  const srv = await startServer(ROOT, { ADMIN_EMAILS: ADMIN, ADMIN_CODE });
  const { req } = srv;
  const account = async (email, ip, extra) => {
    const r = await req("POST", "/api/auth/register", { json: Object.assign({ email, password: "secret123", name: "Test" }, extra || {}), ip });
    assert.ok(r.status === 200 || r.status === 201, "inscription " + email + " : " + r.status);
    return cookieOf(r);
  };

  try {
    t.section("En-têtes de sécurité");
    await t.test("CSP, Permissions-Policy, COOP, nosniff et anti-iframe sont envoyés", async () => {
      const r = await req("GET", "/");
      const csp = r.headers["content-security-policy"] || "";
      assert.ok(/default-src 'self'/.test(csp) && /object-src 'none'/.test(csp) && /frame-ancestors 'self'/.test(csp), "CSP : " + csp);
      assert.ok(/geolocation=\(self\)/.test(r.headers["permissions-policy"] || ""));
      assert.strictEqual(r.headers["cross-origin-opener-policy"], "same-origin");
      assert.strictEqual(r.headers["x-content-type-options"], "nosniff");
      assert.strictEqual(r.headers["x-frame-options"], "SAMEORIGIN");
    });

    t.section("Accès sans connexion");
    for (const u of ["/api/plans", "/api/dashboard", "/api/parcels", "/api/fieldlog", "/api/coop/me", "/api/devices", "/api/quality/overview", "/api/quality/maintenance", "/api/quality/logs", "/api/stock/overview"]) {
      await t.test("GET " + u + " est fermé sans connexion", async () => {
        const r = await req("GET", u);
        assert.ok(r.status === 401 || r.status === 403, "statut " + r.status);
      });
    }
    await t.test("un cookie de session inventé est refusé", async () => {
      assert.strictEqual((await req("GET", "/api/parcels", { cookie: "trv_session=" + "a".repeat(48) })).status, 401);
    });

    t.section("Cloisonnement entre comptes");
    const cookieA = await account("a@secu.ci", "10.9.0.1");
    const cookieB = await account("b@secu.ci", "10.9.0.2");
    let parcelA;
    await t.test("B ne voit pas la parcelle de A", async () => {
      const p = await req("POST", "/api/parcels", { json: { name: "Champ secret A", zone: ZONE }, cookie: cookieA });
      assert.strictEqual(p.status, 200, "création : " + p.status);
      parcelA = (p.json.parcel && p.json.parcel.id) || p.json.id;
      assert.ok(parcelA, "identifiant de parcelle");
      const listB = await req("GET", "/api/parcels", { cookie: cookieB });
      assert.ok(!listB.text.includes("Champ secret A") && !listB.text.includes(parcelA));
    });
    await t.test("B ne peut ni lire ni supprimer la parcelle de A par son identifiant", async () => {
      for (const u of ["/api/parcel/report?id=", "/api/fieldlog?parcel_id=", "/api/parcel/fiche?id="]) {
        const r = await req("GET", u + encodeURIComponent(parcelA), { cookie: cookieB });
        assert.ok(!r.text.includes("Champ secret A"), u + " laisse fuiter la parcelle de A");
      }
      await req("POST", "/api/parcels/delete", { json: { id: parcelA }, cookie: cookieB });
      await req("DELETE", "/api/parcels?id=" + encodeURIComponent(parcelA), { cookie: cookieB });
      const listA = await req("GET", "/api/parcels", { cookie: cookieA });
      assert.ok(listA.text.includes("Champ secret A"), "la parcelle de A a disparu après une tentative de B");
    });

    t.section("Rôles");
    await t.test("un cultivateur ne passe pas les routes d'administration", async () => {
      for (const [m, u] of [["GET", "/api/quality/overview"], ["GET", "/api/quality/maintenance"], ["GET", "/api/quality/logs"], ["GET", "/api/admin/users"], ["POST", "/api/quality/tests"]]) {
        const r = await req(m, u, { cookie: cookieA, json: m === "POST" ? {} : undefined });
        assert.ok(r.status === 401 || r.status === 403 || r.status === 404, m + " " + u + " → " + r.status);
      }
    });
    await t.test("l'administrateur (avec code) voit l'onglet Maintenance, sans aucun secret", async () => {
      await account(ADMIN, "10.9.0.3");
      const lg = await req("POST", "/api/auth/login", { json: { email: ADMIN, password: "secret123", as: "admin", code: ADMIN_CODE }, ip: "10.9.0.3" });
      assert.strictEqual(lg.status, 200, "connexion admin : " + lg.status);
      const r = await req("GET", "/api/quality/maintenance", { cookie: cookieOf(lg) });
      assert.strictEqual(r.status, 200, "statut " + r.status);
      assert.ok(r.json.config && typeof r.json.config["Code administrateur (ADMIN_CODE)"] === "boolean");
      assert.ok(Array.isArray(r.json.models) && Array.isArray(r.json.errors));
      assert.ok(!r.text.includes(ADMIN_CODE), "le code administrateur apparaît dans la réponse");
    });

    t.section("Adresses piégées");
    for (const u of ["/../server.js", "/..%2fserver.js", "/%2e%2e/%2e%2e/etc/passwd", "/public/../.env", "/..\\server.js", "/.env", "/schema.sql", "/package.json"]) {
      await t.test("traversée refusée : " + u, async () => {
        const r = await req("GET", u);
        assert.ok(r.status >= 400, "statut " + r.status);
        assert.ok(!/require\(|SUPABASE_KEY=|root:x:|create table/i.test(r.text), "contenu interne renvoyé");
      });
    }
    await t.test("un caractère nul dans l'adresse donne 400 (pas d'erreur serveur)", async () => {
      assert.strictEqual((await req("GET", "/%00")).status, 400);
      assert.strictEqual((await req("GET", "/app%00.html")).status, 400);
    });

    t.section("Requêtes forgées depuis un autre site (CSRF)");
    await t.test("une action venant d'un autre site est refusée (403)", async () => {
      const r = await req("POST", "/api/parcels", { json: { name: "Forgée", zone: ZONE }, cookie: cookieA, headers: { origin: "https://site-pirate.example" } });
      assert.strictEqual(r.status, 403);
      const listA = await req("GET", "/api/parcels", { cookie: cookieA });
      assert.ok(!listA.text.includes("Forgée"));
    });
    await t.test("une action venant de Terravive même passe", async () => {
      const r = await req("POST", "/api/parcels", { json: { name: "Légitime", zone: ZONE }, cookie: cookieA, headers: { origin: "http://127.0.0.1:" + srv.port } });
      assert.strictEqual(r.status, 200, "statut " + r.status);
    });

    t.section("Limites anti-abus");
    await t.test("changer l'en-tête X-Forwarded-For ne contourne pas la limite d'inscriptions quand Cloudflare donne la vraie adresse", async () => {
      let blocked = false;
      for (let i = 0; i < 14; i++) {
        const r = await req("POST", "/api/auth/register", { json: { email: "spam" + i + "@secu.ci", password: "secret123", name: "S" }, headers: { "x-forwarded-for": "1.2.3." + i, "cf-connecting-ip": "203.0.113.7" } });
        if (r.status === 429) { blocked = true; break; }
      }
      assert.ok(blocked, "15 comptes créés depuis la même adresse réelle sans blocage");
    });

    t.section("Fuites d'informations");
    await t.test("un JSON invalide renvoie 400 sans détail technique", async () => {
      const r = await req("POST", "/api/parcels", { body: "{pas du json", cookie: cookieA, headers: { "content-type": "application/json" } });
      assert.strictEqual(r.status, 400);
      assert.ok(!/at \w+ \(|node:internal|server\.js:\d+/.test(r.text), "trace technique renvoyée : " + r.text);
    });
    await t.test("le serveur tourne toujours, sans erreur fatale", async () => {
      assert.ok(srv.alive());
      assert.ok(!/Rejet non géré|Exception non gérée|Requête en erreur/i.test(srv.logs()), srv.logs().slice(-800));
    });
  } finally {
    await srv.stop();
  }
  process.exit(t.summary() ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
