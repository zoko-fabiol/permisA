import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createCommandesService } from "./commandes.js";
import { createSasPayClient, normalizeInstructions } from "./saspay.js";

const config = {
  siteUrl: "https://livre.example",
  price: 2000,
  paymentMode: "saspay",
  saspay: { baseUrl: "https://sandbox-api.saspay.me/api/v1", secretKey: "test-secret" }
};

const order = {
  reference: "PMA-260101-ABCDE",
  nom: "Jean Mbarga",
  email: "jean@example.com",
  telephone: "612345670",
  operateur: "mtn"
};

test("renvoie les instructions SasPay du paiement push (sans checkout_url)", async () => {
  const client = createSasPayClient(config, async () => new Response(JSON.stringify({
    success: true,
    data: {
      message: "Payment pushed successfully",
      id: "payment-789",
      status: "PENDING",
      checkout_url: "",
      instructions: ["Composez *126# pour valider", { text: "Entrez votre code secret" }]
    },
    code: 201
  }), { status: 201, headers: { "Content-Type": "application/json" } }));

  const result = await client.initiatePayment({ order, requestId: randomUUID(), amount: 2000 });
  assert.equal(result.checkout_url, null);
  assert.deepEqual(result.instructions, ["Composez *126# pour valider", "Entrez votre code secret"]);
});

test("accepte aussi une réponse SasPay non enveloppée", async () => {
  const client = createSasPayClient(config, async () => new Response(JSON.stringify({
    id: "payment-790", status: "PENDING", checkout_url: ""
  }), { status: 201, headers: { "Content-Type": "application/json" } }));
  const result = await client.initiatePayment({ order, requestId: randomUUID(), amount: 2000 });
  assert.equal(result.id, "payment-790");
  assert.deepEqual(result.instructions, []);
});

test("normalise les instructions : texte court, au plus cinq, rien d'autre", () => {
  assert.deepEqual(normalizeInstructions(undefined), []);
  assert.deepEqual(normalizeInstructions("  Validez sur le téléphone  "), ["Validez sur le téléphone"]);
  assert.deepEqual(normalizeInstructions([42, null, { autre: "x" }, "", { message: "ok" }]), ["ok"]);
  assert.equal(normalizeInstructions(["a", "b", "c", "d", "e", "f"]).length, 5);
  assert.equal(normalizeInstructions(["x".repeat(500)])[0].length, 300);
});

test("transaction.cancelled vérifiée passe la commande en EXPIRE, sans jeton", async () => {
  const commande = {
    reference: "PMA-260101-ABCDE", montant: 2000, operateur: "mtn",
    statut: "EN_ATTENTE", saspay_transaction_id: "payment-999"
  };
  let applied;
  const repository = {
    async findBySasPayTransactionId(id) { return id === commande.saspay_transaction_id ? commande : null; },
    async applySasPayWebhook(...values) { applied = values; return true; }
  };
  const provider = {
    async verifyPayment() {
      return { id: "payment-999", status: "CANCELLED", requested_amount: "2000.00", currency: "XAF" };
    }
  };
  const commandes = createCommandesService(repository, config, () => 1000, provider);
  const payload = {
    event: "transaction.cancelled",
    data: { id: "payment-999", status: "CANCELLED", amount: "2000.00", currency: "XAF", country: "CM", network: "mtn_cm" }
  };

  assert.equal(await commandes.traiterWebhookSasPay(payload.event, payload), true);
  assert.equal(applied[2], "EXPIRE");
  assert.equal(applied[5], null);
});

test("ignore les événements et statuts inconnus, même hérités d'Object.prototype", async () => {
  const commandes = createCommandesService({}, config, () => 1000, { async verifyPayment() { throw new Error("pas appelé"); } });
  assert.equal(await commandes.traiterWebhookSasPay("toString", { data: { id: "x" } }), false);
  assert.equal(await commandes.traiterWebhookSasPay("transaction.created", { data: { id: "x" } }), false);

  const commande = {
    reference: "PMA-260101-ABCDE", montant: 2000, statut: "EN_ATTENTE",
    saspay_transaction_id: "payment-1", cree_le: new Date(0)
  };
  let completed = false;
  const repository = {
    async findByReference() { return { ...commande }; },
    async claimSasPayVerification() { return true; },
    async completeSasPayPayment() { completed = true; }
  };
  const verifiant = createCommandesService(repository, config, () => 1000, {
    async verifyPayment() { return { id: "payment-1", status: "toString", requested_amount: "2000.00", currency: "XAF" }; }
  });
  const result = await verifiant.obtenir(commande.reference);
  assert.equal(result.statut, "EN_ATTENTE");
  assert.equal(completed, false);
});
