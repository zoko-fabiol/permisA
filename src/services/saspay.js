import { createHmac, timingSafeEqual } from "node:crypto";

const WEBHOOK_TOLERANCE_SECONDS = 300;

function unwrapResponse(body, response) {
  const data = body?.data ?? body;
  if (!response.ok || body?.success === false) {
    const code = body?.error?.code || body?.code || "provider_error";
    throw new Error(`SasPay a refusé la requête (${response.status}, ${code}).`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("SasPay a retourné une réponse invalide.");
  }
  return data;
}

export function createSasPayClient(config, fetchImpl = fetch) {
  async function call(path, options = {}) {
    let response;
    try {
      response = await fetchImpl(new URL(path, `${config.saspay.baseUrl}/`), {
        ...options,
        headers: {
          Authorization: `Bearer ${config.saspay.secretKey}`,
          Accept: "application/json",
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...options.headers
        },
        signal: AbortSignal.timeout(15000)
      });
    } catch (error) {
      throw new Error(`Connexion à SasPay impossible : ${error.message}`);
    }

    let body;
    try {
      body = await response.json();
    } catch {
      throw new Error("SasPay a retourné une réponse JSON invalide.");
    }
    return unwrapResponse(body, response);
  }

  return {
    async initiatePayment({ order, requestId, amount }) {
      const names = order.nom.trim().split(/\s+/);
      const firstName = names.shift();
      const lastName = names.join(" ") || firstName;
      const returnUrl = new URL("/", config.siteUrl);
      returnUrl.searchParams.set("paiement", order.reference);
      const data = await call("payments/softpay/", {
        method: "POST",
        headers: { "Idempotency-Key": requestId },
        body: JSON.stringify({
          amount: Number(amount).toFixed(2),
          currency: "XAF",
          country: "CM",
          description: "Guide Permis A moto au Cameroun",
          customer: {
            email: order.email,
            first_name: firstName,
            last_name: lastName,
            phone: `+237${order.telephone}`
          },
          network: `${order.operateur}_cm`,
          return_url: returnUrl.toString()
        })
      });
      if (typeof data.id !== "string" || !data.id || typeof data.status !== "string") {
        throw new Error("SasPay n’a pas fourni l’identifiant du paiement.");
      }
      if (data.checkout_url && typeof data.checkout_url !== "string") {
        throw new Error("SasPay a retourné une URL de paiement invalide.");
      }
      if (data.checkout_url) {
        let checkoutUrl;
        try {
          checkoutUrl = new URL(data.checkout_url);
        } catch {
          throw new Error("SasPay a retourné une URL de paiement invalide.");
        }
        if (checkoutUrl.protocol !== "https:") {
          throw new Error("SasPay a retourné une URL de paiement non sécurisée.");
        }
      }
      return {
        id: data.id,
        status: data.status,
        checkout_url: data.checkout_url || null
      };
    },

    async verifyPayment(paymentId) {
      return call(`payments/${encodeURIComponent(paymentId)}/verify/`, { method: "GET" });
    }
  };
}

export function verifySasPayWebhook(rawBody, signature, timestamp, secret, now = Date.now()) {
  if (!Buffer.isBuffer(rawBody) ||
      typeof signature !== "string" ||
      !/^[a-f0-9]{64}$/.test(signature) ||
      typeof timestamp !== "string" ||
      !/^\d{1,12}$/.test(timestamp)) {
    return false;
  }
  const timestampSeconds = Number(timestamp);
  if (!Number.isSafeInteger(timestampSeconds) ||
      Math.abs(Math.floor(now / 1000) - timestampSeconds) > WEBHOOK_TOLERANCE_SECONDS) {
    return false;
  }
  const expected = createHmac("sha256", secret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`), rawBody]))
    .digest();
  const supplied = Buffer.from(signature, "hex");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
