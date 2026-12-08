import express from "express";
import path from "node:path";
import { createConfigRouter } from "./routes/config.js";
import { createPaymentRouter } from "./routes/paiement.js";
import { createSasPayWebhookRouter } from "./routes/saspay-webhook.js";
import { createDownloadRouter } from "./routes/telechargement.js";
import { createAdminRouter } from "./routes/admin.js";

const ROOT = process.cwd();
const PUBLIC_DIR = path.join(ROOT, "public");
const PAYMENT_JSON_LIMIT = 16 * 1024;

function parseServerlessPaymentJson(request, response, next) {
  if (!Buffer.isBuffer(request.body) || !request.is("application/json")) return next();
  if (request.body.length > PAYMENT_JSON_LIMIT) {
    return response.status(413).json({ message: "Les informations du paiement sont trop volumineuses." });
  }

  try {
    request.body = JSON.parse(request.body.toString("utf8"));
  } catch (error) {
    if (!(error instanceof SyntaxError)) return next(error);
    return response.status(400).json({ message: "Le corps JSON du paiement est invalide." });
  }
  return next();
}

export function createApp({
  config = null,
  commandes = null,
  livraison = null,
  repository = null,
  sessionStore = null,
  saspay = null,
  rateLimiters = null,
  serveStatic = true
} = {}) {
  const app = express();
  app.set("trust proxy", 1);
  if (livraison) app.locals.livraison = livraison;

  app.get("/healthz", (_request, response) => {
    response.status(200).json({ status: "ok" });
  });

  if (config && commandes) {
    app.use("/api/config", createConfigRouter(config));
    if (config.paymentMode === "saspay" && saspay && config.saspay?.webhookSecret) {
      app.use("/api/webhooks/saspay", createSasPayWebhookRouter({ config, commandes }));
    }
    app.use(
      "/api/paiement",
      parseServerlessPaymentJson,
      express.json({ limit: "16kb" }),
      createPaymentRouter({ config, commandes, saspay, rateLimiters })
    );
    if (livraison) {
      app.use("/telecharger", createDownloadRouter({ config, commandes, livraison }));
    }
    if (repository && sessionStore) {
      app.use("/admin", createAdminRouter({ config, repository, sessionStore }));
    }
  }

  if (serveStatic) {
    app.use(express.static(PUBLIC_DIR, {
      dotfiles: "deny",
      index: "index.html",
      fallthrough: true
    }));
  }

  app.use((_request, response) => {
    response.status(404).send("Page introuvable.");
  });

  app.use((error, _request, response, _next) => {
    console.error("Erreur serveur :", error);
    if (response.headersSent) return;
    response.status(500).send("Une erreur interne est survenue.");
  });

  return app;
}
