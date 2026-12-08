import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "./config.js";

function environment(overrides = {}) {
  return {
    NODE_ENV: "test",
    PORT: "3000",
    URL_SITE: "http://localhost:3000",
    DB_HOST: "127.0.0.1",
    DB_PORT: "3306",
    DB_USER: "test-user",
    DB_PASSWORD: "test-password",
    DB_NAME: "test-db",
    PRIX_FCFA: "2000",
    PAIEMENT_MODE: "saspay",
    SASPAY_URL_BASE: "https://sandbox-api.saspay.me/api/v1",
    SASPAY_CLE_SECRETE: "sandbox-secret",
    SASPAY_SECRET_WEBHOOK: "",
    LIVRE_PDF_CHEMIN: "./private.pdf",
    DOSSIER_TMP: "./tmp",
    ADMIN_MOT_DE_PASSE_HASH: "$2b$12$" + "a".repeat(53),
    SESSION_SECRET: "a-secure-test-session-secret-with-more-than-32",
    VENDEUR_WHATSAPP: "237699000000",
    ...overrides
  };
}

test("charge SasPay sans secret webhook pour le suivi du statut", () => {
  const config = loadConfig(environment());

  assert.equal(config.saspay.webhookSecret, null);
});

test("conserve l’obligation de configurer la clé secrète SasPay", () => {
  assert.throws(
    () => loadConfig(environment({ SASPAY_CLE_SECRETE: "" })),
    /SASPAY_CLE_SECRETE/
  );
});
