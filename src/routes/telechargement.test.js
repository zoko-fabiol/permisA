import assert from "node:assert/strict";
import { test } from "node:test";
import request from "supertest";
import { createApp } from "../../server.js";

const TOKEN = "a".repeat(64);
const config = {
  paymentMode: "demo",
  price: 2000,
  siteUrl: "https://livre.flashbb.live",
  sellerWhatsApp: "237699000000"
};

function createDownloadApp(overrides = {}) {
  const order = {
    reference: "PMA-261207-ABCDE",
    nom: "Jean Mbarga",
    telephone: "612345678",
    statut: "SUCCES",
    jeton_expire_le: new Date(Date.now() + 60_000),
    nb_telechargements: 0,
    ...overrides
  };
  let generated = 0;
  const commandes = {
    async obtenirParJeton(token) {
      return token === TOKEN ? order : null;
    },
    async enregistrerTelechargement(token) {
      if (token !== TOKEN || order.nb_telechargements >= 5 ||
          order.statut !== "SUCCES" || order.jeton_expire_le <= new Date()) return false;
      order.nb_telechargements += 1;
      return true;
    }
  };
  const livraison = {
    async personnaliser(data) {
      generated += 1;
      assert.equal(data.nom, order.nom);
      assert.equal(data.telephone, order.telephone);
      assert.equal(data.reference, order.reference);
      return Buffer.from("%PDF-test");
    }
  };
  return {
    app: createApp({ config, commandes, livraison }),
    order,
    generated: () => generated
  };
}

test("livre un PDF uniquement après validation puis compte le téléchargement", async () => {
  const fixture = createDownloadApp();
  const response = await request(fixture.app).get("/telecharger").query({ t: TOKEN });

  assert.equal(response.status, 200);
  assert.equal(response.headers["content-type"], "application/pdf");
  assert.match(response.headers["content-disposition"], /Permis-A-moto-Cameroun\.pdf/);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.body.toString(), "%PDF-test");
  assert.equal(fixture.order.nb_telechargements, 1);
  assert.equal(fixture.generated(), 1);
});

test("refuse le sixième téléchargement", async () => {
  const fixture = createDownloadApp();
  const statuses = [];
  for (let index = 0; index < 6; index += 1) {
    statuses.push((await request(fixture.app).get("/telecharger").query({ t: TOKEN })).status);
  }

  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 403]);
  assert.equal(fixture.order.nb_telechargements, 5);
  assert.equal(fixture.generated(), 5);
});

test("refuse les jetons expirés et les paiements non confirmés", async () => {
  const expired = createDownloadApp({ jeton_expire_le: new Date(Date.now() - 60_000) });
  const expiredResponse = await request(expired.app).get("/telecharger").query({ t: TOKEN });
  assert.equal(expiredResponse.status, 410);
  assert.equal(expired.generated(), 0);

  const unpaid = createDownloadApp({ statut: "EN_ATTENTE" });
  const unpaidResponse = await request(unpaid.app).get("/telecharger").query({ t: TOKEN });
  assert.equal(unpaidResponse.status, 403);
  assert.equal(unpaid.generated(), 0);
});

test("affiche une page française pour un jeton invalide", async () => {
  const fixture = createDownloadApp();
  const response = await request(fixture.app).get("/telecharger").query({ t: "invalid" });

  assert.equal(response.status, 404);
  assert.match(response.headers["content-type"], /text\/html/);
  assert.match(response.text, /lien de téléchargement est invalide/i);
  assert.match(response.text, /wa\.me\/237699000000/);
});
