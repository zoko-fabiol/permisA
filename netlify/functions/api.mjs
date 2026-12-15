import serverless from "serverless-http";
import { createApp } from "../../src/app.js";
import { loadNetlifyConfig } from "../../src/netlify-config.js";
import { createFirestoreRepository, FirestoreSessionStore } from "../../src/services/firestore.js";
import { createFirestoreRateLimiters } from "../../src/services/firestore-rate-limit.js";
import { createFirebaseDatabase } from "../../src/services/firebase-admin.js";
import { createCommandesService } from "../../src/services/commandes.js";
import { createLivraisonService } from "../../src/services/livraison.js";
import { loadPrivatePdf } from "../../src/services/private-pdf.js";
import { createSasPayClient } from "../../src/services/saspay.js";

let readyHandler;

async function createHandler() {
  const config = loadNetlifyConfig();
  const db = createFirebaseDatabase(config);
  const repository = createFirestoreRepository(db);
  const saspay = createSasPayClient(config);
  const commandes = createCommandesService(repository, config, undefined, saspay);
  const sessionStore = new FirestoreSessionStore(db);
  const sourcePdf = await loadPrivatePdf(db, config.pdfPath);
  const livraison = await createLivraisonService(sourcePdf);
  const app = createApp({
    config,
    commandes,
    livraison,
    repository,
    sessionStore,
    saspay,
    rateLimiters: createFirestoreRateLimiters(db, config.sessionSecret),
    serveStatic: false
  });
  return serverless(app, { binary: ["application/pdf"] });
}

// IP du client : Netlify la donne dans x-nf-client-connection-ip (sinon la
// première entrée de x-forwarded-for). Sans elle, request.ip reste vide derrière
// serverless-http : express-rate-limit plante (connexion admin en 500) et les
// limites par IP du paiement partagent une même clé pour tous les visiteurs.
function clientIp(event) {
  const headers = event.headers || {};
  const direct = String(headers["x-nf-client-connection-ip"] || "").trim();
  if (direct) return direct;
  const forwarded = String(headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || "0.0.0.0";
}

export function normalizedEvent(event) {
  const rawUrl = new URL(event.rawUrl || `https://netlify.local${event.path || "/"}`);
  const incomingPath = event.path || rawUrl.pathname;
  const functionPrefix = "/.netlify/functions/api";
  const appPath = incomingPath.startsWith(functionPrefix)
    ? incomingPath.slice(functionPrefix.length) || "/"
    : incomingPath;
  rawUrl.pathname = appPath;
  const ip = clientIp(event);
  // L'adresse devient celle de la connexion ; x-forwarded-for est retiré pour
  // que « trust proxy » ne la remplace pas par une valeur fournie par le client.
  const headers = { ...event.headers };
  delete headers["x-forwarded-for"];
  const multiValueHeaders = event.multiValueHeaders ? { ...event.multiValueHeaders } : event.multiValueHeaders;
  if (multiValueHeaders) delete multiValueHeaders["x-forwarded-for"];
  return {
    ...event,
    headers,
    multiValueHeaders,
    requestContext: {
      ...event.requestContext,
      identity: { ...event.requestContext?.identity, sourceIp: ip }
    },
    path: appPath,
    rawUrl: rawUrl.toString()
  };
}

export const handler = async (event, context) => {
  try {
    if (!readyHandler) readyHandler = createHandler();
    const handle = await readyHandler;
    return await handle(normalizedEvent(event), context);
  } catch (error) {
    console.error("Initialisation ou exécution de l’API Netlify impossible :", error);
    return {
      statusCode: 500,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
      body: JSON.stringify({ message: "Le service de paiement est momentanément indisponible." })
    };
  }
};
