"use strict";
// Abonnement du planteur : 5 diagnostics gratuits par mois, paiement Wave déclaré puis validé par l'administrateur.
// L'IA est remplacée par un faux serveur local : aucun appel réel, aucun paiement réel.
const assert = require("assert");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { startServer, cookieOf, createRunner } = require("./harness");
const ROOT = path.join(__dirname, "..");
const ADMIN = "admin@test.ci", CODE = "code-admin-de-test";

async function main() {
  const t = createRunner("Terravive — abonnement et paiement Wave");
  const ai = http.createServer((q, r) => { q.resume(); q.on("end", () => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ content: [{ type: "text", text: "Diagnostic de test" }], stop_reason: "end_turn" })); }); });
  await new Promise((ok) => ai.listen(0, "127.0.0.1", ok));
  const srv = await startServer(ROOT, { ADMIN_EMAILS: ADMIN, ADMIN_CODE: CODE, ANTHROPIC_API_KEY: "cle-factice", ANTHROPIC_BASE_URL: "http://127.0.0.1:" + ai.address().port });
  const { req } = srv;
  const account = async (email, extra) => {
    await req("POST", "/api/auth/register", { json: { email, password: "secret123", name: "Test" } });
    return cookieOf(await req("POST", "/api/auth/login", { json: Object.assign({ email, password: "secret123" }, extra || {}) }));
  };
  const image = "data:image/jpeg;base64," + "A".repeat(400);
  const diag = (cookie) => req("POST", "/api/diagnostic", { cookie, json: { image } });
  const sub = async (cookie) => (await req("GET", "/api/abonnement", { cookie })).json;
  const declare = (cookie, phone, plan) => req("POST", "/api/abonnement/paiement", { cookie, json: { phone, plan: plan || "premium" } });
  const decide = (cookie, id, approve) => req("POST", "/api/admin/payments/decide", { cookie, json: { id, approve } });
  try {
    const user = await account("planteur@test.ci"), other = await account("autre@test.ci"), admin = await account(ADMIN, { as: "admin", code: CODE });
    const pending = async () => (await req("GET", "/api/admin/payments", { cookie: admin })).json.payments;

    await t.test("la page s'affiche et le lien Wave porte le montant", async () => {
      assert.strictEqual((await req("GET", "/abonnement")).status, 200);
      const s = await sub(user);
      assert.deepStrictEqual([s.remaining, s.plans.map((x) => x.id).join(), s.plans[0].price, s.unlimited], [5, "premium", 1000, false]);
      assert.ok(/^https:\/\/pay\.wave\.com\/.*[?&]amount=1000$/.test(s.plans[0].pay_link), s.plans[0].pay_link);
    });
    await t.test("5 diagnostics passent, le 6e est refusé (402)", async () => {
      for (let i = 0; i < 5; i++) assert.strictEqual((await diag(user)).status, 200);
      const r = await diag(user);
      assert.strictEqual(r.status, 402); assert.strictEqual(r.json.quota, true);
      assert.strictEqual((await sub(user)).remaining, 0);
      assert.strictEqual((await sub(other)).remaining, 5, "le compteur est propre à chaque compte");
    });
    await t.test("les diagnostics d'un mois passé ne comptent plus", async () => {
      const f = path.join(srv.dataDir, "store.json"), s = JSON.parse(fs.readFileSync(f, "utf8")), uid = s.questions[0].user_id;
      s.questions.push(...Array.from({ length: 9 }, (_, i) => ({ id: "vieux" + i, user_id: Object.values(s.users).find((u) => u.email === "autre@test.ci").id, question: "[photo] x", created_at: "2020-01-15T00:00:00.000Z" })));
      fs.writeFileSync(f, JSON.stringify(s)); assert.ok(uid);
      assert.strictEqual((await sub(other)).remaining, 5);
    });
    await t.test("déclarer un paiement ne débloque rien avant la validation", async () => {
      assert.strictEqual((await declare(user, "12")).status, 400, "numéro trop court");
      assert.strictEqual((await declare("", "0700000000")).status, 401);
      assert.strictEqual((await declare(user, "07 00 00 00 00")).status, 200);
      assert.strictEqual((await declare(user, "0700000000")).json.already, true, "une seule déclaration en attente");
      assert.strictEqual((await sub(user)).pending, true);
      assert.strictEqual((await diag(user)).status, 402);
      assert.strictEqual((await pending()).length, 1);
    });
    await t.test("un planteur ne peut ni voir ni valider les paiements", async () => {
      const id = (await pending())[0].id;
      assert.strictEqual((await req("GET", "/api/admin/payments", { cookie: user })).status, 403);
      assert.strictEqual((await decide(user, id, true)).status, 403);
      assert.strictEqual((await decide(admin, id, undefined)).status, 400, "une décision floue ne valide rien");
    });
    await t.test("l'administrateur valide : diagnostics illimités pendant 30 jours", async () => {
      const id = (await pending())[0].id;
      assert.strictEqual((await decide(admin, id, true)).status, 200);
      assert.strictEqual((await decide(admin, id, true)).status, 409, "un double clic ne prolonge pas deux fois");
      const s = await sub(user), days = (new Date(s.until) - Date.now()) / 86400000;
      assert.ok(s.unlimited && days > 29.9 && days <= 30, "durée : " + days);
      assert.strictEqual((await diag(user)).status, 200);
    });
    await t.test("un deuxième paiement prolonge l'abonnement", async () => {
      await declare(user, "0700000000"); await decide(admin, (await pending())[0].id, true);
      const days = (new Date((await sub(user)).until) - Date.now()) / 86400000;
      assert.ok(days > 59.9 && days <= 60, "durée : " + days);
    });
    await t.test("un paiement refusé ne débloque rien", async () => {
      await declare(other, "0500000000"); await decide(admin, (await pending())[0].id, false);
      const s = await sub(other); assert.deepStrictEqual([s.unlimited, s.pending], [false, false]);
    });
    await t.test("un abonnement terminé revient à la version gratuite", async () => {
      const f = path.join(srv.dataDir, "store.json"), s = JSON.parse(fs.readFileSync(f, "utf8"));
      s.payments.forEach((x) => { if (x.expires_at) x.expires_at = "2020-01-01T00:00:00.000Z"; }); fs.writeFileSync(f, JSON.stringify(s));
      assert.strictEqual((await sub(user)).unlimited, false); assert.strictEqual((await diag(user)).status, 402);
    });
    await t.test("l'administrateur n'a pas de limite, la démo ne peut pas payer", async () => {
      assert.strictEqual((await sub(admin)).unlimited, true);
      const demo = cookieOf(await req("POST", "/api/auth/demo", { json: {} }));
      assert.strictEqual((await sub(demo)).plans[0].pay_link, null); assert.strictEqual((await declare(demo, "0700000000")).status, 400);
    });
    await t.test("les tarifs sont publics : gratuit, 1 000, 25 000 et 50 000 FCFA, chacun avec ses avantages", async () => {
      const r = await req("GET", "/api/tarifs");
      assert.deepStrictEqual(r.json.plans.map((x) => x.price), [0, 1000, 25000, 50000]);
      assert.ok(r.json.plans.every((x) => x.benefits.length));
      assert.ok((await req("GET", "/")).text.includes('id="tarifsGrid"'));
    });
    await t.test("l'animateur paie pour sa coopérative, au bon montant, et un planteur ne peut pas", async () => {
      assert.strictEqual((await declare(other, "0700000000", "coop_grande")).status, 400);
      assert.strictEqual((await declare(other, "0700000000", "gratuit")).status, 400);
      const anim = await account("anim@test.ci");
      await req("POST", "/api/admin/animator", { cookie: admin, json: { email: "anim@test.ci" } });
      assert.strictEqual((await sub(anim)).plans.length, 0, "il faut d'abord une coopérative");
      assert.strictEqual((await req("POST", "/api/coop/create", { cookie: anim, json: { name: "Coop test", region: "San-Pédro" } })).status, 200);
      const s = await sub(anim);
      assert.deepStrictEqual(s.plans.map((x) => [x.id, x.pay_link.split("amount=")[1]]), [["coop_petite", "25000"], ["coop_grande", "50000"]]);
      assert.strictEqual((await declare(anim, "0700000000", "premium")).status, 400);
      assert.strictEqual((await declare(anim, "0700000000", "coop_petite")).status, 200);
      const outils = ["/api/coop/overview", "/api/coop/equipment", "/api/coop/buy", "/api/coop/impact", "/api/coop/member/plans?memberId=x", "/api/stock/overview", "/api/stock/export.csv?type=sales", "/api/dist"];
      const codes = async (c) => { const out = []; for (const u of outils) out.push((await req("GET", u, { cookie: c })).status); return out; };
      const me = async (c) => (await req("GET", "/api/coop/me", { cookie: c })).json;
      const membre = await account("membre@test.ci");
      if (!(await me(membre)).coop) assert.strictEqual((await req("POST", "/api/coop/join", { cookie: membre, json: { code: (await me(anim)).coop.code } })).status, 200, "on peut rejoindre sans formule");
      assert.deepStrictEqual(await codes(anim), outils.map(() => 402), "un paiement déclaré mais non validé n'ouvre rien");
      assert.strictEqual((await req("POST", "/api/coop/equipment", { cookie: anim, json: { name: "Tracteur" } })).status, 402);
      assert.strictEqual((await req("GET", "/api/coop/equipment", { cookie: membre })).status, 402);
      assert.strictEqual((await req("GET", "/api/stock/overview", { cookie: membre })).status, 403, "le stock reste réservé aux rôles prévus");
      assert.strictEqual((await req("GET", "/api/stock/overview", { cookie: admin })).status, 200, "l'administrateur garde l'accès");
      assert.strictEqual((await req("GET", "/api/coop/equipment")).status, 401);
      assert.strictEqual((await me(anim)).tools, false);
      const p = (await pending())[0];
      assert.ok(p.members >= 2, "l'administrateur voit le nombre d'inscrits : " + p.members);
      assert.deepStrictEqual([p.plan, p.amount_fcfa, p.coop_name, p.region], ["Petite coopérative", 25000, "Coop test", "San-Pédro"]);
      await decide(admin, p.id, true);
      assert.ok((await sub(anim)).until);
      const ok = await codes(anim); assert.ok(!ok.includes(402), "la formule validée ouvre les outils : " + ok);
      assert.strictEqual((await req("GET", "/api/coop/equipment", { cookie: membre })).status, 200, "les membres en profitent aussi");
      assert.strictEqual((await me(anim)).tools, true);
      // Deux coopératives abonnées : chacune ne voit et ne touche que son propre stock.
      const autre = await account("anim2@test.ci");
      await req("POST", "/api/admin/animator", { cookie: admin, json: { email: "anim2@test.ci" } });
      await req("POST", "/api/coop/leave", { cookie: autre, json: {} }); // rattaché d'office à la première coopérative à l'inscription
      assert.strictEqual((await req("POST", "/api/coop/create", { cookie: autre, json: { name: "Coop deux", region: "Man" } })).status, 200);
      await declare(autre, "0700000000", "coop_petite"); await decide(admin, (await pending())[0].id, true);
      const post = (c, u, json) => req("POST", "/api/stock/" + u, { cookie: c, json });
      const prod = (await post(anim, "products", { name: "Cacao test", unit: "kg", price: 1000, is_public: true })).json.product.id;
      assert.strictEqual((await post(anim, "harvests", { product_id: prod, qty: 50, unit: "kg" })).status, 200);
      const vente = (await post(anim, "sales", { customer_name: "Client secret", items: [{ product_id: prod, qty: 5 }] })).json.saleId;
      const prodDispo = async (c) => (await req("GET", "/api/stock/product?id=" + prod, { cookie: c }));
      for (const c of [autre, admin]) {
        assert.strictEqual((await prodDispo(c)).status, 404);
        assert.strictEqual((await req("GET", "/api/stock/sale?id=" + vente, { cookie: c })).status, 404);
        for (const [u, j] of [["products/update", { id: prod, price: 1 }], ["products/delete", { id: prod }], ["sales/validate", { id: vente }], ["sales/cancel", { id: vente }], ["payments", { sale_id: vente, amount: 10, method: "especes" }]])
          assert.strictEqual((await post(c, u, j)).status, 404, u);
        assert.strictEqual((await post(c, "harvests", { product_id: prod, qty: 1 })).status, 400);
        assert.strictEqual((await post(c, "losses", { product_id: prod, qty: 1, cause: "autre" })).status, 400);
        assert.strictEqual((await post(c, "sales", { items: [{ product_id: prod, qty: 1 }] })).status, 400);
        for (const u of ["overview", "products", "producers", "harvests", "losses", "sales", "export.csv?type=products", "export.csv?type=sales"]) {
          const r = await req("GET", "/api/stock/" + u, { cookie: c }); assert.strictEqual(r.status, 200, u);
          assert.ok(!/Cacao test|Client secret/.test(r.text), "fuite vers un autre espace : " + u);
        }
      }
      assert.strictEqual((await post(anim, "sales/validate", { id: vente })).status, 200);
      assert.strictEqual((await prodDispo(anim)).json.product.on_hand, 45, "la vente validée sort du bon stock");
      assert.ok(!/sale_validate/.test((await req("GET", "/api/stock/logs", { cookie: admin })).text), "le journal est séparé aussi");
      assert.ok((await req("GET", "/api/shop/products", { cookie: autre })).text.includes("Cacao test"), "la boutique montre les produits de toutes les coopératives");
      const f = path.join(srv.dataDir, "store.json"), s2 = JSON.parse(fs.readFileSync(f, "utf8"));
      s2.payments.forEach((x) => { if (x.expires_at) x.expires_at = "2020-01-01T00:00:00.000Z"; }); fs.writeFileSync(f, JSON.stringify(s2));
      assert.deepStrictEqual(await codes(anim), outils.map(() => 402), "une formule terminée referme les outils");
      assert.ok((await me(anim)).coop, "la coopérative et ses membres sont conservés");
    });
  } finally { await srv.stop(); ai.close(); }
  process.exit(t.summary() ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
