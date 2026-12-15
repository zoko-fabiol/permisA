import assert from "node:assert/strict";
import { test } from "node:test";
import request from "supertest";
import { createApp } from "../../server.js";
import { loadConfig } from "../config.js";
import { createCommandesService } from "../services/commandes.js";

function createTestApp(extraConfig = {}) {
  const clock = { value: Date.now() };
  const records = new Map();
  const repository = {
    async insert(order) {
      records.set(order.reference, {
        ...order,
        statut: "EN_ATTENTE",
        devise: "XAF",
        jeton_telechargement: null,
        cree_le: new Date(clock.value)
      });
    },
    async findByReference(reference) {
      return records.get(reference) || null;
    },
    async completeDemo(reference, status, token, expiresAt) {
      const order = records.get(reference);
      if (!order || order.statut !== "EN_ATTENTE") return false;
      Object.assign(order, {
        statut: status,
        jeton_telechargement: token,
        jeton_expire_le: expiresAt
      });
      return true;
    },
    async validateManually(reference, token, expiresAt) {
      const order = records.get(reference);
      if (!order || order.statut === "SUCCES") return false;
      Object.assign(order, { statut: "SUCCES", jeton_telechargement: token, jeton_expire_le: expiresAt });
      return true;
    }
  };
  const config = {
    paymentMode: "demo",
    price: 2000,
    siteUrl: "https://livre.flashbb.live",
    sellerWhatsApp: "237699000000",
    ...extraConfig
  };
  const commandes = createCommandesService(repository, config, () => clock.value);
  return { app: createApp({ config, commandes }), clock, records };
}

function commande(telephone, extras = {}) {
  return {
    nom: "Jean Mbarga",
    email: "jean@example.com",
    telephone,
    operateur: "mtn",
    montant: 1,
    devise: "USD",
    produit: "prix fourni par le navigateur ignoré",
    ...extras
  };
}

test("charge la configuration serveur et refuse les variables manquantes", () => {
  assert.throws(() => loadConfig({}), /obligatoires absentes/);
  const config = loadConfig({
    NODE_ENV: "development",
    PORT: "3000",
    URL_SITE: "http://localhost:3000",
    DB_HOST: "127.0.0.1",
    DB_PORT: "3306",
    DB_USER: "local",
    DB_PASSWORD: "local-password",
    DB_NAME: "permis_test",
    PRIX_FCFA: "2000",
    PAIEMENT_MODE: "demo",
    LIVRE_PDF_CHEMIN: "C:\\private\\livre.pdf",
    DOSSIER_TMP: "C:\\private\\tmp",
    ADMIN_MOT_DE_PASSE_HASH: "$2b$12$" + "a".repeat(53),
    SESSION_SECRET: "a-secure-test-session-secret-with-more-than-32",
    VENDEUR_WHATSAPP: "237699000000"
  });
  assert.equal(config.price, 2000);
  assert.equal(config.paymentMode, "demo");

  const saspayConfig = loadConfig({
    NODE_ENV: "production",
    PORT: "3000",
    URL_SITE: "https://livre.example",
    DB_HOST: "localhost",
    DB_PORT: "3306",
    DB_USER: "local",
    DB_PASSWORD: "local-password",
    DB_NAME: "permis_test",
    PRIX_FCFA: "2000",
    PAIEMENT_MODE: "saspay",
    SASPAY_URL_BASE: "https://sandbox-api.saspay.me/api/v1",
    SASPAY_CLE_SECRETE: "sk_test_dummy",
    SASPAY_SECRET_WEBHOOK: "webhook-test-secret",
    LIVRE_PDF_CHEMIN: "C:\\private\\livre.pdf",
    DOSSIER_TMP: "C:\\private\\tmp",
    ADMIN_MOT_DE_PASSE_HASH: "$2b$12$" + "a".repeat(53),
    SESSION_SECRET: "a-secure-test-session-secret-with-more-than-32",
    VENDEUR_WHATSAPP: "237699000000"
  });
  assert.equal(saspayConfig.saspay.baseUrl, "https://sandbox-api.saspay.me/api/v1");
  assert.equal(saspayConfig.saspay.secretKey, "sk_test_dummy");
});

test("sert une configuration publique sans divulguer les secrets", async () => {
  const { app } = createTestApp();
  const response = await request(app).get("/api/config");

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    prix: 2000,
    mode: "demo",
    methode: null,
    whatsapp: "237699000000",
    simulation: false
  });
});

test("fixe le prix côté serveur et confirme le paiement démo après six secondes", async () => {
  const { app, clock, records } = createTestApp();
  const response = await request(app)
    .post("/api/paiement/initier")
    .set("X-Forwarded-For", "198.51.100.21")
    .send(commande("612345671"));

  assert.equal(response.status, 200);
  assert.match(response.body.reference, /^PMA-\d{6}-[A-Z0-9]{5}$/);
  assert.equal(response.body.statut, "EN_ATTENTE");
  assert.equal(records.get(response.body.reference).montant, 2000);

  const pending = await request(app).get("/api/paiement/statut").query({ reference: response.body.reference });
  assert.equal(pending.body.statut, "EN_ATTENTE");

  clock.value += 6000;
  const success = await request(app).get("/api/paiement/statut").query({ reference: response.body.reference });
  assert.equal(success.body.statut, "SUCCES");
  assert.match(success.body.lienTelechargement, /^https:\/\/livre\.flashbb\.live\/telecharger\?t=[a-f0-9]{64}$/);
});

test("simule le refus et l’expiration à partir du dernier chiffre", async () => {
  const { app, clock } = createTestApp();
  for (const [telephone, expected] of [["612345670", "ECHEC"], ["612345679", "EXPIRE"]]) {
    const started = await request(app)
      .post("/api/paiement/initier")
      .set("X-Forwarded-For", telephone.endsWith("0") ? "198.51.100.31" : "198.51.100.32")
      .send(commande(telephone));
    assert.equal(started.status, 200);

    clock.value += 6000;
    const status = await request(app).get("/api/paiement/statut").query({ reference: started.body.reference });
    assert.equal(status.body.statut, expected);
    assert.equal(status.body.lienTelechargement, undefined);
  }
});

test("limite les commandes à trois par numéro sur dix minutes", async () => {
  const { app } = createTestApp();
  const responses = [];
  for (let index = 0; index < 4; index += 1) {
    responses.push(await request(app)
      .post("/api/paiement/initier")
      .set("X-Forwarded-For", "198.51.100.41")
      .send(commande("612345681")));
  }
  assert.deepEqual(responses.map(response => response.status), [200, 200, 200, 429]);
});

test("limite les commandes à cinq par IP sur dix minutes", async () => {
  const { app } = createTestApp();
  const statuses = [];
  for (let index = 1; index <= 6; index += 1) {
    statuses.push((await request(app)
      .post("/api/paiement/initier")
      .set("X-Forwarded-For", "198.51.100.51")
      .send(commande(`6123456${index}1`))).status);
  }
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
});

test("refuse les requêtes invalides et le mode SasPay non encore activé", async () => {
  const { app } = createTestApp();
  const invalid = await request(app)
    .post("/api/paiement/initier")
    .set("X-Forwarded-For", "198.51.100.61")
    .send(commande("60000"));
  assert.equal(invalid.status, 400);

  const config = {
    paymentMode: "saspay",
    price: 2000,
    siteUrl: "https://livre.flashbb.live",
    sellerWhatsApp: "237699000000"
  };
  const notYetEnabled = await request(createApp({ config, commandes: {} }))
    .post("/api/paiement/initier")
    .set("X-Forwarded-For", "198.51.100.62")
    .send(commande("612345691"));
  assert.equal(notYetEnabled.status, 503);
});

test("identifie un champ obligatoire absent sans créer de commande", async () => {
  const { app, records } = createTestApp();
  const payload = commande("612345692");
  delete payload.telephone;

  const response = await request(app)
    .post("/api/paiement/initier")
    .set("X-Forwarded-For", "198.51.100.63")
    .send(payload);

  assert.equal(response.status, 400);
  assert.match(response.body.message, /numéro de téléphone/);
  assert.equal(records.size, 0);
});

test("initie SasPay avec idempotence puis livre uniquement après vérification serveur", async () => {
  const records = new Map();
  const ids = new Map();
  let initCount = 0;
  const repository = {
    async insert(order) {
      if (ids.has(order.requestId)) {
        const error = new Error("duplicate request");
        error.code = "ER_DUP_ENTRY";
        throw error;
      }
      records.set(order.reference, {
        ...order,
        statut: "EN_ATTENTE",
        devise: "XAF",
        saspay_transaction_id: null,
        jeton_telechargement: null,
        cree_le: new Date()
      });
      ids.set(order.requestId, order.reference);
    },
    async findByClientRequestId(requestId) {
      return records.get(ids.get(requestId)) || null;
    },
    async findByReference(reference) {
      return records.get(reference) || null;
    },
    async saveSasPayPayment(reference, requestId, transactionId, checkoutUrl) {
      const order = records.get(reference);
      if (!order || order.requestId !== requestId) return false;
      Object.assign(order, {
        saspay_transaction_id: transactionId,
        saspay_checkout_url: checkoutUrl
      });
      return true;
    },
    async claimSasPayVerification() {
      return true;
    },
    async completeSasPayPayment(reference, status, token, expiresAt) {
      Object.assign(records.get(reference), {
        statut: status,
        jeton_telechargement: token,
        jeton_expire_le: expiresAt
      });
      return true;
    }
  };
  const config = {
    paymentMode: "saspay",
    price: 2000,
    siteUrl: "https://livre.flashbb.live",
    sellerWhatsApp: "237699000000"
  };
  const saspay = {
    async initiatePayment() {
      initCount += 1;
      return {
        id: "saspay-transaction-123",
        status: "PENDING",
        checkout_url: "https://checkout.saspay.me/payment/123"
      };
    },
    async verifyPayment(id) {
      return {
        id,
        status: "SUCCESS",
        requested_amount: "2000.00",
        currency: "XAF"
      };
    }
  };
  const commandes = createCommandesService(repository, config, () => Date.now(), saspay);
  const app = createApp({ config, commandes, saspay });
  const input = commande("612345678", { requestId: "123e4567-e89b-12d3-a456-426614174000" });
  const first = await request(app)
    .post("/api/paiement/initier")
    .set("X-Forwarded-For", "198.51.100.91")
    .send(input);
  assert.equal(first.status, 200);
  assert.equal(first.body.checkout_url, "https://checkout.saspay.me/payment/123");
  assert.equal(first.body.statut, "EN_ATTENTE");

  const retry = await request(app)
    .post("/api/paiement/initier")
    .set("X-Forwarded-For", "198.51.100.92")
    .send(input);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.reference, first.body.reference);
  // Le paiement est déjà confirmé chez SasPay : pas de seconde demande.
  assert.equal(retry.body.statut, "SUCCES");
  assert.equal(initCount, 1);

  const confirmed = await request(app)
    .get("/api/paiement/statut")
    .query({ reference: first.body.reference });
  assert.equal(confirmed.body.statut, "SUCCES");
  assert.match(confirmed.body.lienTelechargement, /\/telecharger\?t=[a-f0-9]{64}$/);
});

test("simuler le paiement : bouton public si activé, refusé si SIMULATION_PAIEMENT=non", async () => {
  const off = createTestApp({ simulation: false });
  const offConfig = await request(off.app).get("/api/config");
  assert.equal(offConfig.body.simulation, false);
  const created = await request(off.app).post("/api/paiement/initier").send(commande("690000001"));
  const refused = await request(off.app).post("/api/paiement/simuler").send({ reference: created.body.reference });
  assert.equal(refused.status, 404);
  assert.equal(off.records.get(created.body.reference).statut, "EN_ATTENTE");

  const on = createTestApp({ simulation: true });
  assert.equal((await request(on.app).get("/api/config")).body.simulation, true);
  const order = await request(on.app).post("/api/paiement/initier").send(commande("690000002"));
  const invalid = await request(on.app).post("/api/paiement/simuler").send({ reference: "nimporte-quoi" });
  assert.equal(invalid.status, 400);

  const simulated = await request(on.app).post("/api/paiement/simuler").send({ reference: order.body.reference });
  assert.equal(simulated.status, 200);
  assert.equal(simulated.body.statut, "SUCCES");
  const token = on.records.get(order.body.reference).jeton_telechargement;
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(simulated.body.lienTelechargement, `https://livre.flashbb.live/telecharger?t=${token}`);

  const status = await request(on.app).get(`/api/paiement/statut?reference=${order.body.reference}`);
  assert.equal(status.body.statut, "SUCCES");
  assert.equal(status.body.lienTelechargement, simulated.body.lienTelechargement);

  const again = await request(on.app).post("/api/paiement/simuler").send({ reference: order.body.reference });
  assert.equal(again.status, 404);
});
