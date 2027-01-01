"use strict";
// Commandes de la boutique : commander, accepter, refuser, annuler, remettre — et la demande d'un certifié pour devenir animateur.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { startServer, cookieOf, createRunner } = require("./harness");
const ADMIN = "admin@test.ci", CODE = "code-admin-de-test";

async function main() {
  const t = createRunner("Terravive — commandes de la boutique");
  const srv = await startServer(path.join(__dirname, ".."), { ADMIN_EMAILS: ADMIN, ADMIN_CODE: CODE });
  const { req } = srv;
  let ip = 1;
  const account = async (name, extra, profile) => {
    const email = name + "@test.ci", from = "10.1.0." + ip++;
    await req("POST", "/api/auth/register", { json: { email, password: "secret123", name, region: "Man", profile }, ip: from });
    return cookieOf(await req("POST", "/api/auth/login", { json: Object.assign({ email, password: "secret123" }, extra || {}), ip: from }));
  };
  const get = (c, u) => req("GET", u, { cookie: c }), post = (c, u, json) => req("POST", u, { cookie: c, json });
  const store = () => JSON.parse(fs.readFileSync(path.join(srv.dataDir, "store.json"), "utf8"));
  try {
    const admin = await account("admin", { as: "admin", code: CODE });
    const coop = async (name) => {
      const c = await account(name);
      await post(admin, "/api/admin/animator", { email: name + "@test.ci" });
      if ((await get(c, "/api/coop/me")).json.coop) await post(c, "/api/coop/leave", {});
      assert.strictEqual((await post(c, "/api/coop/create", { name: "Coop " + name, region: "Man" })).status, 200);
      await post(c, "/api/abonnement/paiement", { phone: "0700000000", plan: "coop_petite" });
      await post(admin, "/api/admin/payments/decide", { id: (await get(admin, "/api/admin/payments")).json.payments[0].id, approve: true });
      return c;
    };
    const anim = await coop("anim"), anim2 = await coop("anim2");
    const client = await account("client", null, "client"), voisin = await account("voisin", null, "client");
    const pid = (await post(anim, "/api/stock/products", { name: "Gombo", unit: "kg", price: 800, is_public: true })).json.product.id;
    await post(anim, "/api/stock/harvests", { product_id: pid, qty: 20, unit: "kg" });
    const stock = async () => (await get(anim, "/api/stock/product?id=" + pid)).json.product.on_hand;
    const order = (c, x) => post(c, "/api/shop/orders", Object.assign({ product_id: pid, qty: 5, phone: "07 00 00 00 01" }, x));
    const mine = async (c) => (await get(c, "/api/shop/orders")).json.orders;
    const sold = async (c) => (await get(c, "/api/stock/orders")).json;
    const decide = (c, id, action, x) => post(c, "/api/stock/orders/decide", Object.assign({ id, action }, x));

    await t.test("la boutique dit qui vend et si on peut commander", async () => {
      const p = (await get(client, "/api/shop/products")).json.products[0];
      assert.deepStrictEqual([p.id, p.seller, p.region, p.can_order], [pid, "Coop anim", "Man", true]);
      assert.ok(!("coop_id" in p));
    });
    await t.test("commandes invalides refusées", async () => {
      assert.strictEqual((await order("", {})).status, 401);
      assert.strictEqual((await order(client, { qty: 0 })).status, 400);
      assert.strictEqual((await order(client, { qty: -3 })).status, 400);
      assert.strictEqual((await order(client, { phone: "12" })).status, 400);
      assert.strictEqual((await order(client, { qty: 21 })).status, 409);
      assert.strictEqual((await order(client, { product_id: "inconnu" })).status, 404);
      const demo = cookieOf(await req("POST", "/api/auth/demo", { json: {} })); assert.strictEqual((await order(demo)).status, 400);
      assert.strictEqual((await mine(client)).length, 0);
    });
    await t.test("le prix vient du serveur, la commission est de 2 %, le stock ne bouge pas encore", async () => {
      assert.strictEqual((await order(client, { unit_price: 1, total: 1, note: "merci" })).json.total, 4000);
      const o = (await sold(anim)).orders[0];
      assert.deepStrictEqual([o.total, o.commission, o.status, o.phone, o.note], [4000, 80, "nouvelle", "0700000001", "merci"]);
      assert.ok(!("user_id" in o)); assert.strictEqual(await stock(), 20);
    });
    await t.test("une autre coopérative, un autre client et un simple planteur ne voient ni ne touchent la commande", async () => {
      const id = (await mine(client))[0].id, planteur = await account("planteur");
      assert.strictEqual((await sold(anim2)).orders.length, 0);
      assert.strictEqual((await decide(anim2, id, "accepter", { message: "ici" })).status, 404);
      assert.strictEqual((await mine(voisin)).length, 0);
      assert.strictEqual((await post(voisin, "/api/shop/orders/cancel", { id })).status, 404);
      for (const c of [client, planteur]) { assert.strictEqual((await get(c, "/api/stock/orders")).status, 403); assert.strictEqual((await decide(c, id, "accepter", { message: "ici" })).status, 403); }
    });
    await t.test("accepter exige le lieu de retrait, sort le stock une seule fois", async () => {
      const id = (await mine(client))[0].id;
      assert.strictEqual((await decide(anim, id, "accepter")).status, 400);
      const both = await Promise.all([decide(anim, id, "accepter", { message: "Magasin, samedi 9 h" }), decide(anim, id, "accepter", { message: "Magasin, samedi 9 h" })]);
      assert.deepStrictEqual(both.map((r) => r.status).sort(), [200, 409]);
      assert.strictEqual(await stock(), 15);
      const o = (await mine(client))[0]; assert.deepStrictEqual([o.status, o.pickup], ["acceptee", "Magasin, samedi 9 h"]);
      assert.strictEqual((await post(client, "/api/shop/orders/cancel", { id })).status, 409);
      assert.strictEqual((await get(anim, "/api/stock/sales")).json.sales.length, 1);
    });
    await t.test("remise et payée : le paiement est inscrit, l'administrateur voit la commission", async () => {
      const id = (await mine(client))[0].id;
      assert.strictEqual((await decide(anim, id, "remettre", { method: "mobile_money" })).status, 200);
      assert.strictEqual((await decide(anim, id, "remettre")).status, 409);
      const s = (await get(anim, "/api/stock/sales")).json.sales[0]; assert.strictEqual(s.remaining, 0);
      assert.deepStrictEqual(store().stock_payments.map((p) => [p.amount, p.method]), [[4000, "mobile_money"]]);
      assert.deepStrictEqual((await sold(admin)).platform, { orders: 1, total: 4000, commission: 80 });
      assert.ok(!(await sold(anim)).platform);
    });
    await t.test("refus avec motif, annulation par le client", async () => {
      await order(client); let id = (await mine(client))[0].id;
      assert.strictEqual((await decide(anim, id, "refuser", { message: "déjà réservé" })).status, 200);
      assert.deepStrictEqual([(await mine(client))[0].status, (await mine(client))[0].reason], ["refusee", "déjà réservé"]);
      await order(client); id = (await mine(client))[0].id;
      assert.strictEqual((await post(client, "/api/shop/orders/cancel", { id })).status, 200);
      assert.strictEqual((await decide(anim, id, "accepter", { message: "ici" })).status, 409);
      assert.strictEqual(await stock(), 15);
    });
    await t.test("annuler après acceptation, par la commande ou par la vente, remet le stock", async () => {
      await order(client); let id = (await mine(client))[0].id;
      await decide(anim, id, "accepter", { message: "ici" }); assert.strictEqual(await stock(), 10);
      assert.strictEqual((await decide(anim, id, "annuler", { message: "panne" })).status, 200); assert.strictEqual(await stock(), 15);
      await order(client); id = (await mine(client))[0].id; await decide(anim, id, "accepter", { message: "ici" });
      const sale = store().shop_orders.find((o) => o.id === id).sale_id;
      assert.strictEqual((await post(anim, "/api/stock/sales/cancel", { id: sale })).status, 200);
      assert.strictEqual(await stock(), 15); assert.strictEqual((await mine(client))[0].status, "annulee");
    });
    await t.test("stock devenu insuffisant : l'acceptation échoue et la commande reste en attente", async () => {
      await order(client, { qty: 15 }); await order(voisin, { qty: 15 });
      assert.strictEqual((await decide(anim, (await mine(client))[0].id, "accepter", { message: "ici" })).status, 200);
      const id = (await mine(voisin))[0].id, r = await decide(anim, id, "accepter", { message: "ici" });
      assert.strictEqual(r.status, 409); assert.ok(/insuffisant/.test(r.json.error));
      assert.strictEqual(await stock(), 0); assert.strictEqual((await mine(voisin))[0].status, "nouvelle");
      await post(anim, "/api/stock/harvests", { product_id: pid, qty: 15, unit: "kg" });
      assert.strictEqual((await decide(anim, id, "accepter", { message: "ici" })).status, 200, "on peut réessayer");
    });
    await t.test("un certifié membre d'une coopérative peut demander à devenir animateur", async () => {
      const c = await account("certifie"), code = (await get(anim, "/api/coop/me")).json.coop.code;
      if (!(await get(c, "/api/coop/me")).json.coop) await post(c, "/api/coop/join", { code });
      await post(c, "/api/certify/request", {});
      await post(admin, "/api/admin/certify-requests/decide", { id: (await get(admin, "/api/admin/certify-requests")).json.requests[0].id, approve: true });
      const me = (await get(c, "/api/coop/me")).json; assert.deepStrictEqual([!!me.coop, me.certified, me.animator], [true, true, false]);
      assert.strictEqual((await post(c, "/api/animator/request", { region: "Man", message: "Je veux animer mon village" })).status, 200);
      const r = (await get(admin, "/api/admin/animator-requests")).json.requests[0]; assert.strictEqual(r.certified, true);
      assert.strictEqual((await post(c, "/api/admin/animator-requests/decide", { id: r.id, approve: true })).status, 403);
      await post(admin, "/api/admin/animator-requests/decide", { id: r.id, approve: true });
      assert.strictEqual((await get(c, "/api/coop/me")).json.animator, true);
      await post(c, "/api/coop/leave", {});
      assert.strictEqual((await post(c, "/api/coop/create", { name: "Coop du village" })).status, 200);
    });
    await t.test("formule terminée : plus de commande possible", async () => {
      await post(anim, "/api/stock/harvests", { product_id: pid, qty: 15, unit: "kg" });
      const s = store(); s.payments.forEach((x) => { if (x.expires_at) x.expires_at = "2020-01-01T00:00:00.000Z"; }); fs.writeFileSync(path.join(srv.dataDir, "store.json"), JSON.stringify(s));
      assert.strictEqual((await get(client, "/api/shop/products")).json.products[0].can_order, false);
      assert.strictEqual((await order(client, { qty: 1 })).status, 409);
    });
  } finally { await srv.stop(); }
  process.exit(t.summary() ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
