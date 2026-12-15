import path from "node:path";
import { saspayDefaultUrl, saspayMethod, simulationActive } from "./saspay-config.js";

function required(env, key) {
  const value = env[key]?.trim();
  if (!value) throw new Error(`Variable Netlify obligatoire absente : ${key}`);
  return value;
}

function origin(value, name) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} doit être une URL valide.`);
  }
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`${name} doit être une origine HTTPS sans chemin ni paramètres.`);
  }
  return url.origin;
}

export function loadNetlifyConfig(env = process.env) {
  const projectId = env.FIREBASE_PROJECT_ID?.trim() || "livre-permis-a";
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) {
    throw new Error("FIREBASE_PROJECT_ID est invalide.");
  }

  let serviceAccount;
  try {
    serviceAccount = JSON.parse(required(env, "FIREBASE_SERVICE_ACCOUNT_JSON"));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON doit contenir le JSON du compte de service Firebase.");
    }
    throw error;
  }
  if (serviceAccount.project_id !== projectId ||
      typeof serviceAccount.client_email !== "string" ||
      typeof serviceAccount.private_key !== "string") {
    throw new Error("Le compte de service Firebase ne correspond pas au projet ou est incomplet.");
  }
  serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, "\n");

  const saspayKey = env.SASPAY_SECRET_KEY?.trim() || env.SASPAY_CLE_SECRETE?.trim();
  if (!saspayKey) throw new Error("Variable Netlify obligatoire absente : SASPAY_SECRET_KEY");
  const rawBaseUrl = saspayDefaultUrl(env, saspayKey);
  const method = saspayMethod(env);
  let apiUrl;
  try {
    apiUrl = new URL(rawBaseUrl);
  } catch {
    throw new Error("SASPAY_URL_BASE doit être une URL valide.");
  }
  if (apiUrl.protocol !== "https:" ||
      !["api.saspay.me", "sandbox-api.saspay.me"].includes(apiUrl.hostname) ||
      apiUrl.pathname.replace(/\/$/, "") !== "/api/v1" ||
      apiUrl.search || apiUrl.hash) {
    throw new Error("SASPAY_URL_BASE doit être l’URL officielle SasPay live ou sandbox, terminée par /api/v1.");
  }

  const price = Number(required(env, "PRIX_FCFA"));
  if (!Number.isSafeInteger(price) || price < 1) {
    throw new Error("PRIX_FCFA doit être un entier positif.");
  }

  const adminPasswordHash = required(env, "ADMIN_MOT_DE_PASSE_HASH");
  if (!/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(adminPasswordHash)) {
    throw new Error("ADMIN_MOT_DE_PASSE_HASH doit être un hachage bcrypt valide.");
  }
  const sessionSecret = required(env, "SESSION_SECRET");
  if (sessionSecret.length < 32) throw new Error("SESSION_SECRET doit contenir au moins 32 caractères.");

  const sellerWhatsApp = required(env, "VENDEUR_WHATSAPP");
  if (!/^\d{10,15}$/.test(sellerWhatsApp)) {
    throw new Error("VENDEUR_WHATSAPP doit contenir uniquement 10 à 15 chiffres.");
  }

  const siteUrl = origin(env.URL_SITE || env.URL || "", "URL_SITE");
  const pdfPath = path.resolve(env.LIVRE_PDF_CHEMIN || path.join(process.cwd(), "Permis A moto Cameroun - Guide et QCM.pdf"));
  const publicDirectory = path.resolve(process.cwd(), "public") + path.sep;
  if (pdfPath.toLowerCase().startsWith(publicDirectory.toLowerCase())) {
    throw new Error("Le PDF source doit rester hors du dossier public.");
  }

  return Object.freeze({
    nodeEnv: "production",
    port: Number(env.PORT) || 8888,
    siteUrl,
    price,
    paymentMode: "saspay",
    pdfPath,
    adminPasswordHash,
    sessionSecret,
    sellerWhatsApp,
    simulation: simulationActive(env),
    firebase: Object.freeze({ projectId, serviceAccount }),
    saspay: Object.freeze({
      baseUrl: `${apiUrl.origin}${apiUrl.pathname}`.replace(/\/$/, ""),
      secretKey: saspayKey,
      method,
      webhookSecret: env.SASPAY_SECRET_WEBHOOK?.trim() || null
    })
  });
}
