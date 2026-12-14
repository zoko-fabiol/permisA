import express from "express";
import { Router } from "express";
import { verifySasPayWebhook } from "../services/saspay.js";
import { WEBHOOK_STATUSES } from "../services/commandes.js";

export function createSasPayWebhookRouter({ config, commandes }) {
  const router = Router();
  router.post("/", express.raw({ type: "application/json", limit: "64kb" }), async (request, response, next) => {
    const signature = request.get("x-webhook-signature");
    const timestamp = request.get("x-webhook-timestamp");
    const eventHeader = request.get("x-webhook-event");
    if (!verifySasPayWebhook(request.body, signature, timestamp, config.saspay.webhookSecret)) {
      return response.status(403).send("Signature SasPay invalide.");
    }

    let payload;
    try {
      payload = JSON.parse(request.body.toString("utf8"));
    } catch {
      return response.status(400).send("Corps du webhook invalide.");
    }
    if (!payload || typeof payload.event !== "string" || payload.event !== eventHeader) {
      return response.status(400).send("Type d’événement SasPay invalide.");
    }
    if (!WEBHOOK_STATUSES[payload.event]) {
      return response.sendStatus(204);
    }

    try {
      const applied = await commandes.traiterWebhookSasPay(payload.event, payload);
      if (!applied) return response.status(404).send("Paiement SasPay introuvable.");
      return response.sendStatus(204);
    } catch (error) {
      return next(error);
    }
  });
  return router;
}
