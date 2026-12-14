import { createHmac, timingSafeEqual } from "node:crypto";

const WEBHOOK_TOLERANCE_SECONDS = 300;
export const CHECKOUT_PREFIX = "session:";
export const SASPAY_LIVE_URL = "https://api.saspay.me/api/v1";
export const SASPAY_SANDBOX_URL = "https://sandbox-api.saspay.me/api/v1";

function unwrapResponse(body, response) {
  const data = body?.data ?? body;
  if (!response.ok || body?.success === false) {
    const code = body?.error?.code || body?.code || "provider_error";
    const error = new Error(`SasPay a refusé la requête (${response.status}, ${code}).`);
    error.status = response.status;
    error.code = typeof code === "string" ? code : String(code);
    const detail = body?.message || body?.error?.message || body?.error?.detail || body?.detail;
    error.providerMessage = typeof detail === "string" ? detail.slice(0, 300) : "";
    throw error;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("SasPay a retourné une réponse invalide.");
  }
  return data;
}

/* SasPay renvoie des `instructions` à afficher au client en paiement « push »
   (type non documenté : chaîne, liste de chaînes ou d’objets). On ne garde que du texte court. */
export function normalizeInstructions(raw) {
  const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return items
    .map(item => typeof item === "string"
      ? item
      : item && typeof item === "object"
        ? item.text || item.message || item.instruction || item.description || ""
        : "")
    .filter(text => typeof text === "string")
    .map(text => text.trim().slice(0, 300))
    .filter(Boolean)
    .slice(0, 5);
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
      const failure = new Error(`Connexion à SasPay impossible : ${error.message}`);
      failure.code = "network";
      throw failure;
    }

    let body;
    try {
      body = await response.json();
    } catch {
      throw new Error("SasPay a retourné une réponse JSON invalide.");
    }
    return unwrapResponse(body, response);
  }

  // SasPay exige un e-mail client ; comme CSW-Arcade, on en fournit un de repli.
  function fallbackEmail(order) {
    return order.email ||
      `client-${String(order.reference || "commande").toLowerCase()}@${new URL(config.siteUrl).hostname}`;
  }

  function checkedCheckoutUrl(value) {
    if (value && typeof value !== "string") {
      throw new Error("SasPay a retourné une URL de paiement invalide.");
    }
    if (!value) return null;
    let checkoutUrl;
    try {
      checkoutUrl = new URL(value);
    } catch {
      throw new Error("SasPay a retourné une URL de paiement invalide.");
    }
    if (checkoutUrl.protocol !== "https:") {
      throw new Error("SasPay a retourné une URL de paiement non sécurisée.");
    }
    return checkoutUrl.toString();
  }

  /* Page de paiement hébergée SasPay (même parcours que CSW-Arcade) : le client
     choisit MTN ou Orange sur la page SasPay. L’identifiant de session est
     préfixé par CHECKOUT_PREFIX pour le distinguer d’un identifiant de paiement. */
  async function createCheckoutSession({ order, amount }) {
    const returnUrl = new URL("/", config.siteUrl);
    returnUrl.searchParams.set("paiement", order.reference);
    const email = fallbackEmail(order);
    const data = await call("checkout-sessions/", {
      method: "POST",
      body: JSON.stringify({
        amount: Number(amount).toFixed(2),
        currency: "XAF",
        country: "CM",
        description: "Guide Permis A moto au Cameroun",
        customer_email: email,
        customer_name: order.nom.trim(),
        customer_phone: `+237${order.telephone}`,
        return_url: returnUrl.toString(),
        metadata: { reference: order.reference }
      })
    });
    if (typeof data.id !== "string" || !data.id) {
      throw new Error("SasPay n’a pas fourni l’identifiant de la session de paiement.");
    }
    const checkoutUrl = checkedCheckoutUrl(data.checkout_url);
    if (!checkoutUrl) throw new Error("SasPay n’a pas fourni la page de paiement.");
    return {
      id: `${CHECKOUT_PREFIX}${data.id}`,
      status: typeof data.status === "string" ? data.status : "PENDING",
      checkout_url: checkoutUrl,
      instructions: []
    };
  }

  return {
    method: config.saspay.method || "softpay",

    async initiatePayment(input) {
      if ((config.saspay.method || "softpay") === "checkout") return createCheckoutSession(input);
      return this.initiateSoftPay(input);
    },

    async checkoutStatus(storedId) {
      const sessionId = String(storedId).startsWith(CHECKOUT_PREFIX)
        ? String(storedId).slice(CHECKOUT_PREFIX.length)
        : String(storedId);
      const data = await call(`checkout-sessions/${encodeURIComponent(sessionId)}/status/`, { method: "GET" });
      return {
        status: typeof data.status === "string" ? data.status.toUpperCase() : "",
        transactionId: typeof data.transaction_id === "string" && data.transaction_id ? data.transaction_id : null,
        transactionStatus: typeof data.transaction_status === "string" ? data.transaction_status.toUpperCase() : ""
      };
    },

    async initiateSoftPay({ order, requestId, amount }) {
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
            email: fallbackEmail(order),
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
        checkout_url: data.checkout_url || null,
        instructions: normalizeInstructions(data.instructions)
      };
    },

    async verifyPayment(paymentId) {
      return call(`payments/${encodeURIComponent(paymentId)}/verify/`, { method: "GET" });
    },

    // Détail complet (attempts[], status_logs[]) pour connaître le motif d’un échec.
    async getTransaction(transactionId) {
      return call(`transactions/${encodeURIComponent(transactionId)}/`, { method: "GET" });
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
