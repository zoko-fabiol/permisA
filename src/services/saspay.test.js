import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { test } from "node:test";
import { createCommandesService } from "./commandes.js";
import { createSasPayClient, verifySasPayWebhook } from "./saspay.js";

const config = {
  siteUrl: "https://livre.example",
  price: 2000,
  paymentMode: "saspay",
  saspay: {
    baseUrl: "https://sandbox-api.saspay.me/api/v1",
    secretKey: "test-secret",
    webhookSecret: "webhook-secret"
  }
};

test("initie le SoftPay avec le prix XAF, l'identité client et la clé idempotente", async () => {
  let call;
  const client = createSasPayClient(config, async (url, options) => {
    call = { url: url.toString(), options };
    return new Response(JSON.stringify({
      success: true,
      data: { id: "payment-123", status: "PENDING", checkout_url: "https://checkout.saspay.me/pay/123" }
    }), { status: 201, headers: { "Content-Type": "application/json" } });
  });
  const order = {
    reference: "PMA-260101-ABCDE",
    nom: "Jean Mbarga",
    email: "jean@example.com",
    telephone: "612345678",
    operateur: "mtn"
  };
  const result = await client.initiatePayment({ order, requestId: randomUUID(), amount: 2000 });

  assert.equal(result.id, "payment-123");
  assert.equal(result.checkout_url, "https://checkout.saspay.me/pay/123");
  assert.equal(call.url, "https://sandbox-api.saspay.me/api/v1/payments/softpay/");
  assert.equal(call.options.headers.Authorization, "Bearer test-secret");
  assert.equal(call.options.headers["Idempotency-Key"].length, 36);
  assert.deepEqual(JSON.parse(call.options.body), {
    amount: "2000.00",
    currency: "XAF",
    country: "CM",
    description: "Guide Permis A moto au Cameroun",
    customer: {
      email: "jean@example.com",
      first_name: "Jean",
      last_name: "Mbarga",
      phone: "+237612345678"
    },
    network: "mtn_cm",
    return_url: "https://livre.example/?paiement=PMA-260101-ABCDE"
  });
});

test("vérifie l’état auprès de SasPay et valide la signature HMAC du corps brut", async () => {
  let requestedUrl;
  const client = createSasPayClient(config, async url => {
    requestedUrl = url.toString();
    return new Response(JSON.stringify({
      data: { id: "payment-123", status: "SUCCESS", requested_amount: "2000.00", currency: "XAF" }
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const payment = await client.verifyPayment("payment-123");
  assert.equal(payment.status, "SUCCESS");
  assert.equal(requestedUrl, "https://sandbox-api.saspay.me/api/v1/payments/payment-123/verify/");

  const timestamp = String(Math.floor(Date.now() / 1000));
  const body = Buffer.from('{"event":"transaction.success"}');
  const signature = createHmac("sha256", config.saspay.webhookSecret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`), body]))
    .digest("hex");
  assert.equal(verifySasPayWebhook(body, signature, timestamp, config.saspay.webhookSecret), true);
  assert.equal(verifySasPayWebhook(Buffer.from("{}"), signature, timestamp, config.saspay.webhookSecret), false);
  assert.equal(verifySasPayWebhook(body, signature, "1", config.saspay.webhookSecret), false);
});

test("déduplique une intention client et refuse la réutilisation avec d’autres données", async () => {
  const records = new Map();
  let inserts = 0;
  const repository = {
    async insert(order) {
      inserts += 1;
      if (records.has(order.requestId)) {
        const error = new Error("duplicate");
        error.code = "ER_DUP_ENTRY";
        throw error;
      }
      records.set(order.requestId, { ...order, statut: "EN_ATTENTE" });
    },
    async findByClientRequestId(id) {
      return [...records.values()].find(record => record.requestId === id) || null;
    }
  };
  const commandes = createCommandesService(repository, config);
  const requestId = randomUUID();
  const input = {
    requestId,
    nom: "Jean Mbarga",
    email: "jean@example.com",
    telephone: "612345678",
    operateur: "mtn"
  };

  const first = await commandes.creer(input);
  const retry = await commandes.creer(input);
  assert.equal(retry.reference, first.reference);
  assert.equal(inserts, 2);
  await assert.rejects(
    commandes.creer({ ...input, telephone: "612345679" }),
    error => error.code === "IDEMPOTENCY_CONFLICT"
  );
  assert.equal(inserts, 3);
});

test("ne confirme une commande que si le statut, le montant et la devise concordent", async () => {
  const order = {
    reference: "PMA-260101-ABCDE",
    montant: 2000,
    devise: "XAF",
    statut: "EN_ATTENTE",
    saspay_transaction_id: "payment-123"
  };
  let completed;
  const repository = {
    async findByReference() {
      return { ...order, statut: completed?.status || order.statut, jeton_telechargement: completed?.token || null };
    },
    async claimSasPayVerification() {
      return true;
    },
    async completeSasPayPayment(reference, status, token, expiresAt) {
      completed = { reference, status, token, expiresAt };
      return true;
    }
  };
  const provider = {
    async verifyPayment() {
      return { id: "payment-123", status: "SUCCESS", requested_amount: "2000.00", currency: "XAF" };
    }
  };
  const commandes = createCommandesService(repository, config, () => 1000, provider);
  const result = await commandes.obtenir(order.reference);
  assert.equal(result.statut, "SUCCES");
  assert.match(completed.token, /^[a-f0-9]{64}$/);

  completed = null;
  provider.verifyPayment = async () => ({
    id: "payment-123",
    status: "SUCCESS",
    requested_amount: "1900.00",
    currency: "XAF"
  });
  await assert.rejects(commandes.obtenir(order.reference), /ne correspondent pas/);
});

test("n’applique un webhook qu’après vérification et rapprochement de la transaction", async () => {
  const order = {
    reference: "PMA-260101-ABCDE",
    montant: 2000,
    operateur: "orange",
    statut: "EN_ATTENTE",
    saspay_transaction_id: "payment-456"
  };
  let applied;
  const repository = {
    async findBySasPayTransactionId(id) {
      return id === order.saspay_transaction_id ? order : null;
    },
    async applySasPayWebhook(...values) {
      applied = values;
      return true;
    }
  };
  const provider = {
    async verifyPayment() {
      return {
        id: "payment-456",
        status: "SUCCESS",
        requested_amount: "2000.00",
        currency: "XAF"
      };
    }
  };
  const commandes = createCommandesService(repository, config, () => 1000, provider);
  const payload = {
    event: "transaction.success",
    data: {
      id: "payment-456",
      status: "SUCCESS",
      amount: "2000.00",
      currency: "XAF",
      country: "CM",
      network: "orange_cm"
    }
  };

  assert.equal(await commandes.traiterWebhookSasPay(payload.event, payload), true);
  assert.equal(applied[0], order.reference);
  assert.equal(applied[1], "payment-456");
  assert.equal(applied[2], "SUCCES");
  assert.match(applied[5], /^[a-f0-9]{64}$/);

  await assert.rejects(
    commandes.traiterWebhookSasPay(payload.event, {
      ...payload,
      data: { ...payload.data, amount: "1900.00" }
    }),
    /ne correspond pas/
  );
});
