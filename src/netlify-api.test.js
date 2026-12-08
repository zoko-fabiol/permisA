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
