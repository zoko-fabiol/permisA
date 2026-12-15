import path from "node:path";
import { saspayDefaultUrl, saspayMethod, simulationActive } from "./saspay-config.js";

const REQUIRED_ALWAYS = [
  "NODE_ENV",
  "PORT",
  "URL_SITE",
  "DB_HOST",
  "DB_PORT",
  "DB_USER",
  "DB_PASSWORD",
  "DB_NAME",
  "PRIX_FCFA",
  "PAIEMENT_MODE",
  "LIVRE_PDF_CHEMIN",
  "DOSSIER_TMP",
  "ADMIN_MOT_DE_PASSE_HASH",
  "SESSION_SECRET",
  "VENDEUR_WHATSAPP"
];

function requireValue(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Variable d’environnement obligatoire absente : ${name}`);
  return value;
}

function requireUrl(value, name, allowLocalHttp = false) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} doit être une URL valide.`);
  }
  const localHttp = allowLocalHttp && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !localHttp) throw new Error(`${name} doit utiliser HTTPS.`);
  return url;
}

export function loadConfig(env = process.env) {
  const missing = REQUIRED_ALWAYS.filter(name => !env[name]?.trim());
  if (env.PAIEMENT_MODE === "saspay" &&
      !env.SASPAY_SECRET_KEY?.trim() && !env.SASPAY_CLE_SECRETE?.trim()) {
    missing.push("SASPAY_SECRET_KEY (ou SASPAY_CLE_SECRETE)");
  }
  if (missing.length) {
    throw new Error(`Variables d’environnement obligatoires absentes : ${missing.join(", ")}`);
  }

  const nodeEnv = requireValue(env, "NODE_ENV");
  if (!["development", "test", "production"].includes(nodeEnv)) throw new Error("NODE_ENV invalide.");

  const port = Number(requireValue(env, "PORT"));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT invalide.");

  const siteUrl = requireUrl(requireValue(env, "URL_SITE"), "URL_SITE", nodeEnv !== "production");
  if (siteUrl.pathname !== "/" || siteUrl.search || siteUrl.hash) throw new Error("URL_SITE doit être l’origine du site, sans chemin ni paramètres.");

  const dbPort = Number(requireValue(env, "DB_PORT"));
  if (!Number.isInteger(dbPort) || dbPort < 1 || dbPort > 65535) throw new Error("DB_PORT invalide.");

  const price = Number(requireValue(env, "PRIX_FCFA"));
  if (!Number.isSafeInteger(price) || price < 1) throw new Error("PRIX_FCFA doit être un entier positif.");

  const paymentMode = requireValue(env, "PAIEMENT_MODE");
  if (!["demo", "saspay"].includes(paymentMode)) throw new Error("PAIEMENT_MODE doit valoir demo ou saspay.");

  const pdfPath = path.resolve(requireValue(env, "LIVRE_PDF_CHEMIN"));
  const tempDirectory = path.resolve(requireValue(env, "DOSSIER_TMP"));
  const adminPasswordHash = requireValue(env, "ADMIN_MOT_DE_PASSE_HASH");
  if (!/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(adminPasswordHash)) {
    throw new Error("ADMIN_MOT_DE_PASSE_HASH doit être un hachage bcrypt valide.");
  }

  const sessionSecret = requireValue(env, "SESSION_SECRET");
  if (sessionSecret.length < 32) throw new Error("SESSION_SECRET doit contenir au moins 32 caractères.");

  const whatsapp = requireValue(env, "VENDEUR_WHATSAPP");
  if (!/^\d{10,15}$/.test(whatsapp)) throw new Error("VENDEUR_WHATSAPP doit contenir uniquement 10 à 15 chiffres.");

  const config = {
    nodeEnv,
    port,
    siteUrl: siteUrl.origin,
    db: {
      host: requireValue(env, "DB_HOST"),
      port: dbPort,
      user: requireValue(env, "DB_USER"),
      password: requireValue(env, "DB_PASSWORD"),
      name: requireValue(env, "DB_NAME")
    },
    price,
    paymentMode,
    pdfPath,
    tempDirectory,
    adminPasswordHash,
    sessionSecret,
    sellerWhatsApp: whatsapp,
    simulation: simulationActive(env)
  };

  if (paymentMode === "saspay") {
    const secretKey = env.SASPAY_SECRET_KEY?.trim() || env.SASPAY_CLE_SECRETE.trim();
    const apiUrl = requireUrl(saspayDefaultUrl(env, secretKey), "SASPAY_URL_BASE", nodeEnv !== "production");
    config.saspay = {
      baseUrl: `${apiUrl.origin}${apiUrl.pathname}`.replace(/\/$/, ""),
      secretKey,
      method: saspayMethod(env),
      webhookSecret: env.SASPAY_SECRET_WEBHOOK?.trim() || null
    };
  }

  return Object.freeze(config);
}
