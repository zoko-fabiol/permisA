import assert from "node:assert/strict";
import express from "express";
import { test } from "node:test";
import request from "supertest";
import serverless from "serverless-http";
import { normalizedEvent } from "../netlify/functions/api.mjs";
import { createApp } from "./app.js";

test("retire le préfixe de fonction Netlify et conserve les paramètres d’URL", () => {
  const event = normalizedEvent({
    path: "/.netlify/functions/api/api/webhooks/saspay",
    rawUrl: "https://permis.example/.netlify/functions/api/api/webhooks/saspay?source=provider"
  });

  assert.equal(event.path, "/api/webhooks/saspay");
  assert.equal(new URL(event.rawUrl).pathname, "/api/webhooks/saspay");
  assert.equal(new URL(event.rawUrl).search, "?source=provider");
});

test("l’adaptateur Netlify transmet le corps JSON brut aux webhooks Express", async () => {
  const app = express();
  app.post("/", express.raw({ type: "application/json" }), (request, response) => {
    response.json({ isBuffer: Buffer.isBuffer(request.body), body: request.body.toString("utf8") });
  });
  const handler = serverless(app);
  const rawBody = '{"event":"transaction.success","data":{"amount":"2000.00"}}';
  const result = await handler({
    httpMethod: "POST",
    path: "/",
    rawUrl: "https://permis.example/",
    headers: { "content-type": "application/json" },
    body: rawBody,
    isBase64Encoded: false
  }, {});

  assert.equal(result.statusCode, 200);
  assert.deepEqual(JSON.parse(result.body), { isBuffer: true, body: rawBody });
});

test("décode le corps JSON Buffer d’une requête de paiement adaptée par Netlify", async () => {
  const createdOrders = [];
  const app = createApp({
    config: {
      paymentMode: "demo",
      price: 2000,
      siteUrl: "https://permis.example"
    },
    commandes: {
      async creer(order) {
        createdOrders.push(order);
        return {
          reference: "PMA-261208-ABCDE",
          statut: "EN_ATTENTE",
          requestId: order.requestId
        };
      }
    },
    rateLimiters: {
      byIp: (_request, _response, next) => next(),
      byTelephone: (_request, _response, next) => next()
    },
    serveStatic: false
  });
  const handler = serverless(app);
  const payload = {
    nom: "Jean Mbarga",
    email: "jean@example.com",
    telephone: "612345678",
    operateur: "mtn",
    requestId: "550e8400-e29b-41d4-a716-446655440000"
  };
  const result = await handler({
    httpMethod: "POST",
    path: "/api/paiement/initier",
    rawUrl: "https://permis.example/api/paiement/initier",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    isBase64Encoded: false
  }, {});

  assert.equal(result.statusCode, 200);
  assert.equal(createdOrders[0].nom, payload.nom);
  assert.equal(createdOrders[0].telephone, payload.telephone);
  assert.equal(createdOrders[0].operateur, payload.operateur);
});

test("ne monte pas la route webhook quand aucun secret webhook n’est configuré", async () => {
  const app = createApp({
    config: {
      paymentMode: "saspay",
      saspay: { secretKey: "test-secret", webhookSecret: null }
    },
    commandes: {},
    saspay: {},
    serveStatic: false
  });

  const response = await request(app)
    .post("/api/webhooks/saspay")
    .send({ event: "transaction.success" });

  assert.equal(response.status, 404);
});
