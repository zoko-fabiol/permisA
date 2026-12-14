import { SASPAY_LIVE_URL, SASPAY_SANDBOX_URL } from "./services/saspay.js";

/* Configuration SasPay minimale, comme CSW-Arcade : seule la clé secrète est
   obligatoire (SASPAY_SECRET_KEY ou SASPAY_CLE_SECRETE). Sans URL explicite,
   une clé sk_test_ vise la sandbox, toute autre clé l’API live. */
export function saspayDefaultUrl(env, secretKey) {
  const explicit = env.SASPAY_URL_BASE?.trim() || env.SASPAY_BASE_URL?.trim();
  if (explicit) return explicit;
  return secretKey.startsWith("sk_test_") ? SASPAY_SANDBOX_URL : SASPAY_LIVE_URL;
}

/* checkout (défaut) : page de paiement hébergée SasPay, le client y choisit
   MTN ou Orange. softpay : demande envoyée directement sur le téléphone. */
export function saspayMethod(env) {
  const method = env.SASPAY_METHODE?.trim().toLowerCase() || "checkout";
  if (!["checkout", "softpay"].includes(method)) {
    throw new Error("SASPAY_METHODE doit valoir checkout ou softpay.");
  }
  return method;
}
