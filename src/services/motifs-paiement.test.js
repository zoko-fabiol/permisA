import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import request from "supertest";
import { createApp } from "../../server.js";
import { createCommandesService } from "./commandes.js";
import { MESSAGES_MOTIFS, classerMotif, messageDuStatut, motifDeCreation, motifDuPaiement } from "./motifs-paiement.js";

test("classe les motifs d’échec Mobile Money courants", () => {
  assert.equal(classerMotif("Solde insuffisant"), "SOLDE_INSUFFISANT");
  assert.equal(classerMotif("INSUFFICIENT_FUNDS"), "SOLDE_INSUFFISANT");
  assert.equal(classerMotif("Solde opérateur insuffisant côté gateway"), "SERVICE");
  assert.equal(classerMotif("Invalid PIN entered"), "CODE_PIN");
  assert.equal(classerMotif("Transaction timed out"), "DELAI");
  assert.equal(classerMotif("Payment cancelled by user"), "ANNULE");
  assert.equal(classerMotif("Subscriber not registered"), "NUMERO");
  assert.equal(classerMotif("Daily limit exceeded"), "PLAFOND");
  assert.equal(classerMotif("Service temporairement indisponible"), "SERVICE");
  assert.equal(classerMotif(""), null);
  assert.equal(classerMotif("xyz"), null);
});

test("lit le motif dans attempts[] puis status_logs[]", () => {
  assert.equal(motifDuPaiement({ status: "FAILED", attempts: [{ status: "FAILED", error_code: "", error_message: "Insufficient balance" }] }), "SOLDE_INSUFFISANT");
  assert.equal(motifDuPaiement({ status: "FAILED", status_logs: [{ to_status: "FAILED", reason: "Délai de validation dépassé" }] }), "DELAI");
  assert.equal(motifDuPaiement({ status: "FAILED" }), "AUTRE");
  assert.equal(motifDuPaiement({ status: "CANCELLED" }), "ANNULE");
});

test("traduit les refus SasPay à la création", () => {
  assert.equal(motifDeCreation({ status: 422, code: "invalid_customer" }), "NUMERO");
  assert.equal(motifDeCreation({ status: 422, code: "invalid_method" }), "OPERATEUR");
  assert.equal(motifDeCreation({ status: 422, code: "no_route_available" }), "SERVICE");
  assert.equal(motifDeCreation({ status: 401, code: "401" }), "SERVICE");
  assert.equal(motifDeCreation({ status: 400, code: "x", providerMessage: "Solde insuffisant" }), "SOLDE_INSUFFISANT");
  assert.equal(motifDeCreation({ status: 400, code: "x", providerMessage: "???" }), null);
});

test("message du statut selon le motif", () => {
  assert.equal(messageDuStatut("ECHEC", "SOLDE_INSUFFISANT"), MESSAGES_MOTIFS.SOLDE_INSUFFISANT);
  assert.equal(messageDuStatut("ECHEC", null), MESSAGES_MOTIFS.AUTRE);
  assert.match(messageDuStatut("EXPIRE", null), /expiré/);
  assert.equal(messageDuStatut("SUCCES", "AUTRE"), "Paiement confirmé.");
});

function memoryRepository() {
  const records = new Map();
  const ids = new Map();
  return {
    records,
    async insert(order) {
      if (ids.has(order.requestId)) {
        const error = new Error("duplicate");
        error.code = "ER_DUP_ENTRY";
        throw error;
      }
      records.set(order.reference, { ...order, email: order.email || null, statut: "EN_ATTENTE", saspay_transaction_id: null, cree_le: new Date() });
      ids.set(order.requestId, order.reference);
    },
    async findByClientRequestId(requestId) { return records.get(ids.get(requestId)) || null; },
    async findByReference(reference) { return records.get(reference) || null; },
    async saveSasPayPayment(reference, _requestId, transactionId, checkoutUrl) {
      Object.assign(records.get(reference), { saspay_transaction_id: transactionId, saspay_checkout_url: checkoutUrl });
      return true;
    },
    async claimSasPayVerification() { return true; },
    async completeSasPayPayment(reference, status, token, expiresAt, motif) {
      const order = records.get(reference);
      if (!order || order.statut !== "EN_ATTENTE") return false;
      Object.assign(order, { statut: status, jeton_telechargement: token, jeton_expire_le: expiresAt, motif_echec: motif || null });
      return true;
    }
  };
}

const config = { paymentMode: "saspay", price: 1000, siteUrl: "https://permisa.netlify.app", sellerWhatsApp: "237699000000" };
const input = (telephone) => ({ nom: "Jean", telephone, operateur: "mtn", email: "", requestId: randomUUID() });

test("solde insuffisant : la vérification affiche le motif au client", async () => {
  const repository = memoryRepository();
  const saspay = {
    method: "softpay",
    async initiatePayment() { return { id: "pay-1", status: "PENDING", checkout_url: null, instructions: [] }; },
    async verifyPayment(id) { return { id, status: "FAILED", currency: "XAF", requested_amount: "1000.00" }; },
    async getTransaction() { return { attempts: [{ status: "FAILED", error_message: "Solde insuffisant du client" }] }; }
  };
  const app = createApp({ config, commandes: createCommandesService(repository, config, () => Date.now(), saspay), saspay });
  const first = await request(app).post("/api/paiement/initier").set("X-Forwarded-For", "198.51.100.150").send(input("677100001"));
  assert.equal(first.status, 200);

  const status = await request(app).get("/api/paiement/statut").query({ reference: first.body.reference });
  assert.equal(status.body.statut, "ECHEC");
  assert.equal(status.body.motif, "SOLDE_INSUFFISANT");
  assert.equal(status.body.message, MESSAGES_MOTIFS.SOLDE_INSUFFISANT);
});

test("numéro refusé par SasPay à la création : 422 clair et commande close", async () => {
  const repository = memoryRepository();
  const saspay = {
    method: "softpay",
    async initiatePayment() {
      const error = new Error("SasPay a refusé la requête (422, invalid_customer).");
      error.status = 422;
      error.code = "invalid_customer";
      throw error;
    }
  };
  const app = createApp({ config, commandes: createCommandesService(repository, config, () => Date.now(), saspay), saspay });
  const response = await request(app).post("/api/paiement/initier").set("X-Forwarded-For", "198.51.100.151").send(input("677100002"));
  assert.equal(response.status, 422);
  assert.equal(response.body.motif, "NUMERO");
  assert.equal(response.body.message, MESSAGES_MOTIFS.NUMERO);
  assert.equal(repository.records.get(response.body.reference).statut, "ECHEC");
});
