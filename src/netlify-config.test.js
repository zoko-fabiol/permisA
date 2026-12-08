import assert from "node:assert/strict";
import { test } from "node:test";
import { loadNetlifyConfig } from "./netlify-config.js";

const serviceAccount = {
  project_id: "livre-permis-a",
  client_email: "firebase-admin@example.iam.gserviceaccount.com",
  private_key: "test-key-part-1\\ntest-key-part-2"
};

function environment(overrides = {}) {
  return {
    FIREBASE_PROJECT_ID: "livre-permis-a",
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(serviceAccount),
    URL_SITE: "https://permis.example",
    PRIX_FCFA: "2000",
    SASPAY_URL_BASE: "https://sandbox-api.saspay.me/api/v1",
    SASPAY_CLE_SECRETE: "sandbox-secret",
    SASPAY_SECRET_WEBHOOK: "webhook-secret",
    ADMIN_MOT_DE_PASSE_HASH: "$2b$12$" + "a".repeat(53),
    SESSION_SECRET: "a-secure-test-session-secret-with-more-than-32",
    VENDEUR_WHATSAPP: "237699000000",
    ...overrides
  };
}

test("charge la configuration Netlify serveur sans activer de mode démo", () => {
  const config = loadNetlifyConfig(environment());

  assert.equal(config.firebase.projectId, "livre-permis-a");
  assert.equal(config.firebase.serviceAccount.private_key, serviceAccount.private_key.replace(/\\n/g, "\n"));
  assert.equal(config.paymentMode, "saspay");
  assert.equal(config.saspay.baseUrl, "https://sandbox-api.saspay.me/api/v1");
});

test("charge la configuration sans secret webhook pour le suivi du statut", () => {
  const env = environment();
  delete env.SASPAY_SECRET_WEBHOOK;

  const config = loadNetlifyConfig(env);

  assert.equal(config.saspay.webhookSecret, null);
});

test("refuse les identifiants Firebase incomplets et les paramètres non sécurisés", () => {
  assert.throws(
    () => loadNetlifyConfig(environment({ FIREBASE_SERVICE_ACCOUNT_JSON: "not-json" })),
    /doit contenir le JSON/
  );
  assert.throws(
    () => loadNetlifyConfig(environment({
      FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ ...serviceAccount, project_id: "other-project" })
    })),
    /ne correspond pas au projet/
  );
  assert.throws(
    () => loadNetlifyConfig(environment({ SASPAY_URL_BASE: "http://sandbox-api.saspay.me/api/v1" })),
    /URL officielle SasPay/
  );
  assert.throws(
    () => loadNetlifyConfig(environment({ URL_SITE: "http://permis.example" })),
    /origine HTTPS/
  );
});
