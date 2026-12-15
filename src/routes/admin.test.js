import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import expressSession from "express-session";
import bcrypt from "bcrypt";
import request from "supertest";
import { createAdminRouter } from "./admin.js";

class MemorySessionStore extends expressSession.Store {
  constructor() {
    super();
    this.sessions = new Map();
  }

  get(id, callback) {
    callback(null, this.sessions.get(id) || null);
  }

  set(id, value, callback = () => {}) {
    this.sessions.set(id, value);
    callback();
  }

  destroy(id, callback = () => {}) {
    this.sessions.delete(id);
    callback();
  }

  touch(id, value, callback = () => {}) {
    this.sessions.set(id, value);
    callback();
  }
}

function csrfFrom(response) {
  const match = response.text.match(/name="_csrf" value="([^"]+)"/);
  assert.ok(match, "le formulaire doit contenir un jeton CSRF");
  return match[1];
}

async function setup() {
  const store = new MemorySessionStore();
  const config = {
    nodeEnv: "test",
    sessionSecret: "test-session-secret-with-more-than-thirty-two-characters",
    adminPasswordHash: await bcrypt.hash("admin-secret", 4),
    siteUrl: "https://example.test"
  };
  const calls = { filters: null, renewed: null, validated: null };
  const repository = {
    async listOrders(filters) {
      calls.filters = filters;
      return [{
        reference: "PMA-260101-ABCDE",
        nom: '<script>alert("x")</script>',
        telephone: "690123456",
        operateur: "mtn",
        montant: 1500,
        devise: "XAF",
        statut: "SUCCES",
        nb_telechargements: 1,
        cree_le: new Date("2026-01-01T10:00:00Z")
      }, {
        reference: "PMA-260101-FGHIJ",
        nom: "Client test",
        telephone: "690000000",
        operateur: "orange",
        montant: 1500,
        devise: "XAF",
        statut: "ECHEC",
        nb_telechargements: 0,
        cree_le: new Date("2026-01-01T11:00:00Z")
      }];
    },
    async validateManually(reference, token, expiresAt) {
      calls.validated = { reference, token, expiresAt };
      return reference === "PMA-260101-FGHIJ";
    },
    async getSalesSummary() {
      return { ventes: 1, total_fcfa: 1500 };
    },
    async regenerateDownloadToken(reference, token) {
      calls.renewed = { reference, token };
      return true;
    }
  };
  const server = express();
  server.use("/admin", createAdminRouter({ config, repository, sessionStore: store }));
  server.use((error, _request, response, _next) => {
    response.status(500).send(error.message);
  });
  return { client: request.agent(server), calls };
}

test("admin exige CSRF avant la connexion et limite l'accès aux commandes", async () => {
  const { client } = await setup();
  const login = await client.get("/admin");
  assert.equal(login.status, 200);
  assert.match(login.headers["set-cookie"][0], /HttpOnly/);
  assert.match(login.headers["set-cookie"][0], /SameSite=Strict/);

  const rejected = await client.post("/admin/connexion").type("form").send({ password: "admin-secret" });
  assert.equal(rejected.status, 403);
  const unauthorized = await client.get("/admin");
  assert.equal(unauthorized.status, 200);
  assert.match(unauthorized.text, /Administration/);
});

test("authentifie, filtre, échappe les commandes et régénère un lien", async () => {
  const { client, calls } = await setup();
  const initial = await client.get("/admin");
  const initialCookie = initial.headers["set-cookie"][0].split(";")[0];
  const login = await client.post("/admin/connexion")
    .type("form")
    .send({ _csrf: csrfFrom(initial), password: "admin-secret" });
  assert.equal(login.status, 303);
  assert.notEqual(login.headers["set-cookie"][0].split(";")[0], initialCookie);

  const dashboard = await client.get("/admin?status=SUCCES&from=2026-01-01&search=690");
  assert.equal(dashboard.status, 200);
  assert.deepEqual(calls.filters, {
    status: "SUCCES",
    from: "2026-01-01",
    to: null,
    search: "690"
  });
  assert.match(dashboard.text, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.doesNotMatch(dashboard.text, /<script>alert/);

  const csrf = csrfFrom(dashboard);
  const renewed = await client.post("/admin/commandes/PMA-260101-ABCDE/renvoyer")
    .type("form")
    .send({ _csrf: csrf });
  assert.equal(renewed.status, 200);
  assert.equal(calls.renewed.reference, "PMA-260101-ABCDE");
  assert.match(calls.renewed.token, /^[a-f0-9]{64}$/);
  assert.match(renewed.text, new RegExp(`https://example\\.test/telecharger\\?t=${calls.renewed.token}`));

  const badFilter = await client.get("/admin?status=SUCCES%27%20OR%201%3D1");
  assert.equal(badFilter.status, 400);
});

test("valide manuellement une commande non payée et donne le lien", async () => {
  const { client, calls } = await setup();
  const unauthenticated = await client.post("/admin/commandes/PMA-260101-FGHIJ/valider").type("form").send({});
  assert.equal(unauthenticated.status, 401);
  assert.equal(calls.validated, null);

  const initial = await client.get("/admin");
  await client.post("/admin/connexion").type("form").send({ _csrf: csrfFrom(initial), password: "admin-secret" });
  const dashboard = await client.get("/admin");
  assert.match(dashboard.text, /PMA-260101-FGHIJ\/valider/);
  assert.match(dashboard.text, /Valider le paiement/);
  const csrf = csrfFrom(dashboard);

  const noCsrf = await client.post("/admin/commandes/PMA-260101-FGHIJ/valider").type("form").send({});
  assert.equal(noCsrf.status, 403);
  assert.equal(calls.validated, null);

  const validated = await client.post("/admin/commandes/PMA-260101-FGHIJ/valider").type("form").send({ _csrf: csrf });
  assert.equal(validated.status, 200);
  assert.equal(calls.validated.reference, "PMA-260101-FGHIJ");
  assert.match(calls.validated.token, /^[a-f0-9]{64}$/);
  assert.ok(calls.validated.expiresAt.getTime() > Date.now());
  assert.match(validated.text, new RegExp(`https://example\\.test/telecharger\\?t=${calls.validated.token}`));

  const alreadyPaid = await client.post("/admin/commandes/PMA-260101-ABCDE/valider").type("form").send({ _csrf: csrf });
  assert.equal(alreadyPaid.status, 404);
  assert.match(alreadyPaid.text, /déjà payée/);
});

test("simulation depuis la page d'achat : réservée à l'administrateur connecté", async () => {
  const { client, calls } = await setup();
  const visitor = await client.get("/admin/essai");
  assert.equal(visitor.status, 401);
  assert.deepEqual(visitor.body, { admin: false });
  const refused = await client.post("/admin/commandes/PMA-260101-FGHIJ/simuler");
  assert.equal(refused.status, 401);
  assert.equal(calls.validated, null);

  const initial = await client.get("/admin");
  await client.post("/admin/connexion").type("form").send({ _csrf: csrfFrom(initial), password: "admin-secret" });
  const essai = await client.get("/admin/essai");
  assert.equal(essai.status, 200);
  assert.equal(essai.body.admin, true);
  assert.match(essai.body.csrf, /^[a-f0-9]{64}$/);

  const noCsrf = await client.post("/admin/commandes/PMA-260101-FGHIJ/simuler");
  assert.equal(noCsrf.status, 403);
  assert.equal(calls.validated, null);

  const simulated = await client.post("/admin/commandes/PMA-260101-FGHIJ/simuler").set("x-csrf-token", essai.body.csrf);
  assert.equal(simulated.status, 200);
  assert.equal(simulated.body.statut, "SUCCES");
  assert.equal(simulated.body.reference, "PMA-260101-FGHIJ");
  assert.equal(simulated.body.lienTelechargement, `https://example.test/telecharger?t=${calls.validated.token}`);

  const alreadyPaid = await client.post("/admin/commandes/PMA-260101-ABCDE/simuler").set("x-csrf-token", essai.body.csrf);
  assert.equal(alreadyPaid.status, 404);
  assert.match(alreadyPaid.body.message, /déjà payée/);
});
