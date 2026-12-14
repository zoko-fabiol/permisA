import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import request from "supertest";
import { createApp } from "../../server.js";
import { loadNetlifyConfig } from "../netlify-config.js";
import { createCommandesService } from "./commandes.js";
import { CHECKOUT_PREFIX, createSasPayClient } from "./saspay.js";

const checkoutConfig = {
  siteUrl: "https://permisa.netlify.app",
  saspay: { baseUrl: "https://sandbox-api.saspay.me/api/v1", secretKey: "sk_test_x", method: "checkout" }
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("crée une page de paiement hébergée SasPay en XAF avec la référence au retour", async () => {
  let sent;
  const client = createSasPayClient(checkoutConfig, async (url, options) => {
    sent = { url: String(url), options, body: JSON.parse(options.body) };
    return jsonResponse({ success: true, data: { id: "sess-1", status: "PENDING", checkout_url: "https://pay.saspay.me/c/sess-1" } }, 201);
  });
  const result = await client.initiatePayment({
    order: { reference: "PMA-261214-ABCDE", nom: "Jean", telephone: "677123456", operateur: "mtn", email: "" },
    requestId: randomUUID(),
    amount: 2000
  });

  assert.equal(sent.url, "https://sandbox-api.saspay.me/api/v1/checkout-sessions/");
  assert.equal(sent.options.headers["Idempotency-Key"], undefined);
  assert.equal(sent.body.amount, "2000.00");
  assert.equal(sent.body.currency, "XAF");
  assert.equal(sent.body.country, "CM");
  assert.equal(sent.body.customer_name, "Jean");
  assert.equal(sent.body.customer_phone, "+237677123456");
  assert.equal(sent.body.customer_email, "client-pma-261214-abcde@permisa.netlify.app");
  assert.equal(sent.body.return_url, "https://permisa.netlify.app/?paiement=PMA-261214-ABCDE");
  assert.deepEqual(result, {
    id: `${CHECKOUT_PREFIX}sess-1`,
    status: "PENDING",
    checkout_url: "https://pay.saspay.me/c/sess-1",
    instructions: []
  });
});

test("SoftPay accepte un seul nom et sans e-mail, comme CSW-Arcade", async () => {
  let body;
  const client = createSasPayClient(
    { ...checkoutConfig, saspay: { ...checkoutConfig.saspay, method: "softpay" } },
    async (_url, options) => {
      body = JSON.parse(options.body);
      return jsonResponse({ success: true, data: { id: "pay-1", status: "PENDING", checkout_url: "" } }, 201);
    }
  );
  const result = await client.initiatePayment({
    order: { reference: "PMA-261214-ABCDE", nom: "Jean", telephone: "677123456", operateur: "mtn", email: "" },
    requestId: randomUUID(),
    amount: 2000
  });
  assert.equal(body.network, "mtn_cm");
  assert.equal(body.customer.first_name, "Jean");
  assert.equal(body.customer.last_name, "Jean");
  assert.equal(body.customer.email, "client-pma-261214-abcde@permisa.netlify.app");
  assert.equal(body.return_url, "https://permisa.netlify.app/?paiement=PMA-261214-ABCDE");
  assert.equal(result.checkout_url, null);
});

test("refuse une session sans page de paiement HTTPS", async () => {
  const client = createSasPayClient(checkoutConfig, async () =>
    jsonResponse({ id: "sess-2", status: "PENDING", checkout_url: "http://pay.saspay.me/c/sess-2" }, 201));
  await assert.rejects(
    client.initiatePayment({ order: { reference: "PMA-261214-ABCDE", nom: "Jean", telephone: "677123456" }, amount: 2000 }),
    /non sécurisée/
  );
});

test("lit le statut de session et l’identifiant de transaction", async () => {
  let calledUrl;
  const client = createSasPayClient(checkoutConfig, async url => {
    calledUrl = String(url);
    return jsonResponse({ id: "sess-1", status: "paid", transaction_id: "tx-9", transaction_status: "success" });
  });
  const status = await client.checkoutStatus(`${CHECKOUT_PREFIX}sess-1`);
  assert.equal(calledUrl, "https://sandbox-api.saspay.me/api/v1/checkout-sessions/sess-1/status/");
  assert.deepEqual(status, { status: "PAID", transactionId: "tx-9", transactionStatus: "SUCCESS" });
});

function sessionOrderService(sessionStatus, payment) {
  const order = {
    reference: "PMA-261214-ABCDE",
    telephone: "677123456",
    montant: 2000,
    statut: "EN_ATTENTE",
    saspay_transaction_id: `${CHECKOUT_PREFIX}sess-1`
  };
  const completed = [];
  const repository = {
    async findByReference() { return order; },
    async claimSasPayVerification() { return true; },
    async completeSasPayPayment(reference, status, token) {
      completed.push({ status, token });
      order.statut = status;
      return true;
    }
  };
  const saspay = {
    async checkoutStatus() { return sessionStatus; },
    async verifyPayment(id) { return { id, ...payment }; }
  };
  const service = createCommandesService(repository, { paymentMode: "saspay", price: 2000 }, () => Date.now(), saspay);
  return { service, completed };
}

test("valide la commande quand la transaction de la session est payée et vérifiée", async () => {
  const { service, completed } = sessionOrderService(
    { status: "PAID", transactionId: "tx-9", transactionStatus: "SUCCESS" },
    { status: "SUCCESS", currency: "XAF", requested_amount: "2000.00" }
  );
  await service.obtenir("PMA-261214-ABCDE");
  assert.equal(completed.length, 1);
  assert.equal(completed[0].status, "SUCCES");
  assert.match(completed[0].token, /^[a-f0-9]{64}$/);
});

test("refuse une transaction de session au mauvais montant", async () => {
  const { service, completed } = sessionOrderService(
    { status: "PAID", transactionId: "tx-9", transactionStatus: "SUCCESS" },
    { status: "SUCCESS", currency: "XAF", requested_amount: "200.00" }
  );
  await assert.rejects(service.obtenir("PMA-261214-ABCDE"), /ne correspondent pas/);
  assert.equal(completed.length, 0);
});

test("laisse la commande en attente après un échec : le client peut réessayer sur la page SasPay", async () => {
  const { service, completed } = sessionOrderService(
    { status: "PENDING", transactionId: "tx-9", transactionStatus: "FAILED" },
    { status: "FAILED", currency: "XAF", requested_amount: "2000.00" }
  );
  await service.obtenir("PMA-261214-ABCDE");
  assert.equal(completed.length, 0);
});

test("expire la commande quand la session SasPay est expirée", async () => {
  const { service, completed } = sessionOrderService(
    { status: "EXPIRED", transactionId: null, transactionStatus: "" },
    null
  );
  await service.obtenir("PMA-261214-ABCDE");
  assert.deepEqual(completed.map(c => c.status), ["EXPIRE"]);
});

test("route checkout : un seul nom suffit et un nouvel envoi réutilise la même page SasPay", async () => {
  const records = new Map();
  const ids = new Map();
  let sessions = 0;
  const repository = {
    async insert(order) {
      if (ids.has(order.requestId)) {
        const error = new Error("duplicate request");
        error.code = "ER_DUP_ENTRY";
        throw error;
      }
      // Comme Firestore et MySQL : un e-mail vide est stocké à null.
      records.set(order.reference, { ...order, email: order.email || null, statut: "EN_ATTENTE", saspay_transaction_id: null, cree_le: new Date() });
      ids.set(order.requestId, order.reference);
    },
    async findByClientRequestId(requestId) { return records.get(ids.get(requestId)) || null; },
    async findByReference(reference) { return records.get(reference) || null; },
    async saveSasPayPayment(reference, requestId, transactionId, checkoutUrl) {
      Object.assign(records.get(reference), { saspay_transaction_id: transactionId, saspay_checkout_url: checkoutUrl });
      return true;
    },
    async claimSasPayVerification() { return false; }
  };
  const config = { paymentMode: "saspay", price: 2000, siteUrl: "https://permisa.netlify.app", sellerWhatsApp: "237699000000" };
  const saspay = {
    method: "checkout",
    async initiatePayment({ order }) {
      sessions += 1;
      assert.equal(order.reference.startsWith("PMA-"), true);
      return { id: `${CHECKOUT_PREFIX}sess-${sessions}`, status: "PENDING", checkout_url: `https://pay.saspay.me/c/${sessions}`, instructions: [] };
    }
  };
  const commandes = createCommandesService(repository, config, () => Date.now(), saspay);
  const app = createApp({ config, commandes, saspay });
  const input = { nom: "Jean", telephone: "677123457", operateur: "mtn", email: "", requestId: randomUUID() };

  const first = await request(app).post("/api/paiement/initier").set("X-Forwarded-For", "198.51.100.120").send(input);
  assert.equal(first.status, 200);
  assert.equal(first.body.checkout_url, "https://pay.saspay.me/c/1");

  const again = await request(app).post("/api/paiement/initier").set("X-Forwarded-For", "198.51.100.121").send(input);
  assert.equal(again.status, 200);
  assert.equal(again.body.reference, first.body.reference);
  assert.equal(again.body.checkout_url, "https://pay.saspay.me/c/1");
  assert.equal(sessions, 1);
});

function netlifyEnv(overrides) {
  return {
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      project_id: "livre-permis-a",
      client_email: "firebase-admin@example.iam.gserviceaccount.com",
      private_key: "k"
    }),
    URL_SITE: "https://permis.example",
    PRIX_FCFA: "2000",
    ADMIN_MOT_DE_PASSE_HASH: "$2b$12$" + "a".repeat(53),
    SESSION_SECRET: "a-secure-test-session-secret-with-more-than-32",
    VENDEUR_WHATSAPP: "237699000000",
    ...overrides
  };
}

test("configuration minimale : la clé seule suffit, l’URL suit le type de clé", () => {
  const sandbox = loadNetlifyConfig(netlifyEnv({ SASPAY_SECRET_KEY: "sk_test_abc" }));
  assert.equal(sandbox.saspay.baseUrl, "https://sandbox-api.saspay.me/api/v1");
  assert.equal(sandbox.saspay.method, "softpay");
  assert.equal(sandbox.saspay.webhookSecret, null);

  const live = loadNetlifyConfig(netlifyEnv({ SASPAY_CLE_SECRETE: "sk_live_abc" }));
  assert.equal(live.saspay.baseUrl, "https://api.saspay.me/api/v1");

  const checkout = loadNetlifyConfig(netlifyEnv({ SASPAY_SECRET_KEY: "sk_live_abc", SASPAY_METHODE: "checkout" }));
  assert.equal(checkout.saspay.method, "checkout");

  assert.throws(() => loadNetlifyConfig(netlifyEnv({})), /SASPAY_SECRET_KEY/);
  assert.throws(() => loadNetlifyConfig(netlifyEnv({ SASPAY_SECRET_KEY: "k", SASPAY_METHODE: "carte" })), /SASPAY_METHODE/);
});
