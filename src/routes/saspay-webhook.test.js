import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import express from "express";
import request from "supertest";
import { createSasPayWebhookRouter } from "./saspay-webhook.js";

const secret = "test-webhook-secret";

function signedRequest(body, timestamp = String(Math.floor(Date.now() / 1000))) {
  const rawBody = Buffer.from(JSON.stringify(body));
  const signature = createHmac("sha256", secret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`), rawBody]))
    .digest("hex");
  return { rawBody, signature, timestamp };
}

test("vérifie la signature et l’événement SasPay avant de le traiter", async () => {
  const received = [];
  const app = express();
  app.use("/webhook", createSasPayWebhookRouter({
    config: { saspay: { webhookSecret: secret } },
    commandes: {
      async traiterWebhookSasPay(event, payload) {
        received.push({ event, payload });
        return true;
      }
    }
  }));
  const payload = {
    event: "transaction.success",
    data: { id: "payment-123", status: "SUCCESS" }
  };
  const signed = signedRequest(payload);
  const response = await request(app)
    .post("/webhook")
    .set("Content-Type", "application/json")
    .set("X-Webhook-Signature", signed.signature)
    .set("X-Webhook-Timestamp", signed.timestamp)
    .set("X-Webhook-Event", payload.event)
    .send(signed.rawBody.toString("utf8"));

  assert.equal(response.status, 204);
  assert.deepEqual(received, [{ event: payload.event, payload }]);
});

test("transmet transaction.cancelled et ignore les autres événements signés", async () => {
  const received = [];
  const app = express();
  app.use("/webhook", createSasPayWebhookRouter({
    config: { saspay: { webhookSecret: secret } },
    commandes: { async traiterWebhookSasPay(event) { received.push(event); return true; } }
  }));
  for (const event of ["transaction.cancelled", "webhook.test", "toString"]) {
    const payload = { event, data: { id: "payment-123" } };
    const signed = signedRequest(payload);
    const response = await request(app)
      .post("/webhook")
      .set("Content-Type", "application/json")
      .set("X-Webhook-Signature", signed.signature)
      .set("X-Webhook-Timestamp", signed.timestamp)
      .set("X-Webhook-Event", event)
      .send(signed.rawBody.toString("utf8"));
    assert.equal(response.status, 204);
  }
  assert.deepEqual(received, ["transaction.cancelled"]);
});

test("rejette les signatures invalides et les événements non cohérents", async () => {
  const app = express();
  app.use("/webhook", createSasPayWebhookRouter({
    config: { saspay: { webhookSecret: secret } },
    commandes: { async traiterWebhookSasPay() { return true; } }
  }));
  const payload = { event: "transaction.success", data: {} };
  const signed = signedRequest(payload);
  const badSignature = await request(app)
    .post("/webhook")
    .set("Content-Type", "application/json")
    .set("X-Webhook-Signature", "0".repeat(64))
    .set("X-Webhook-Timestamp", signed.timestamp)
    .set("X-Webhook-Event", payload.event)
    .send(signed.rawBody.toString("utf8"));
  assert.equal(badSignature.status, 403);

  const wrongEvent = await request(app)
    .post("/webhook")
    .set("Content-Type", "application/json")
    .set("X-Webhook-Signature", signed.signature)
    .set("X-Webhook-Timestamp", signed.timestamp)
    .set("X-Webhook-Event", "transaction.failed")
    .send(signed.rawBody.toString("utf8"));
  assert.equal(wrongEvent.status, 400);
});
