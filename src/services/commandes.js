import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { CHECKOUT_PREFIX } from "./saspay.js";
import { aUnMotifExploitable, motifDuPaiement } from "./motifs-paiement.js";

const DEMO_DELAY_MS = 6000;
const TOKEN_LIFETIME_MS = 72 * 60 * 60 * 1000;
const DUPLICATE_ENTRY = "ER_DUP_ENTRY";
// Sans prototype : une valeur comme « toString » ne doit jamais correspondre.
export const WEBHOOK_STATUSES = Object.freeze({
  __proto__: null,
  "transaction.success": "SUCCESS",
  "transaction.failed": "FAILED",
  "transaction.cancelled": "CANCELLED"
});
const ORDER_STATUSES = Object.freeze({ __proto__: null, SUCCESS: "SUCCES", FAILED: "ECHEC", CANCELLED: "EXPIRE" });
// Statuts de session hébergée qui ne peuvent plus aboutir à un paiement.
const CLOSED_SESSION_STATUSES = new Set(["EXPIRED", "CANCELLED", "CANCELED"]);

function nouvelleReference(now) {
  const date = new Date(now).toISOString().slice(2, 10).replaceAll("-", "");
  const aleatoire = randomInt(36 ** 5).toString(36).padStart(5, "0").toUpperCase();
  return `PMA-${date}-${aleatoire}`;
}

function toTimestamp(value) {
  if (value instanceof Date) return value.getTime();
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function sameAmount(value, amount) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && Math.round(parsed * 100) === amount * 100;
}

function assertSasPayPayment(payment, order) {
  if (payment.id !== order.saspay_transaction_id ||
      payment.currency !== "XAF" ||
      !sameAmount(payment.requested_amount, order.montant)) {
    throw new Error("Les détails du paiement SasPay ne correspondent pas à la commande.");
  }
}

function sameIntent(existing, order) {
  return existing.nom === order.nom &&
    existing.email === (order.email || null) &&
    existing.telephone === order.telephone &&
    existing.operateur === order.operateur &&
    Number(existing.montant) === order.montant;
}

export function createCommandesService(repository, config, clock = () => Date.now(), saspay = null) {
  // Motif d’un échec : d’abord la réponse de vérification, sinon le détail de
  // la transaction (attempts[], status_logs[]). Ne bloque jamais la commande.
  async function motifDEchec(payment, transactionId) {
    if (aUnMotifExploitable(payment) || typeof saspay?.getTransaction !== "function") {
      return motifDuPaiement(payment);
    }
    try {
      const detail = await saspay.getTransaction(transactionId);
      return motifDuPaiement({ ...payment, ...detail, status: payment.status });
    } catch (error) {
      console.error("Motif d’échec SasPay indisponible :", error.message);
      return motifDuPaiement(payment);
    }
  }

  return {
    async creer(input) {
      const requestId = input.requestId || randomUUID();
      const order = {
        ...input,
        requestId,
        montant: config.price
      };

      for (let attempt = 0; attempt < 5; attempt += 1) {
        order.reference = nouvelleReference(clock());
        try {
          await repository.insert(order);
          return { reference: order.reference, statut: "EN_ATTENTE", requestId };
        } catch (error) {
          if (error.code !== DUPLICATE_ENTRY) throw error;
          const existing = await repository.findByClientRequestId?.(requestId);
          if (existing) {
            if (!sameIntent(existing, order)) {
              const conflict = new Error("Cette requête de paiement a déjà été utilisée avec d’autres informations.");
              conflict.code = "IDEMPOTENCY_CONFLICT";
              throw conflict;
            }
            return {
              reference: existing.reference,
              statut: existing.statut,
              requestId
            };
          }
          if (attempt === 4) throw error;
        }
      }

      throw new Error("Impossible de générer une référence de commande unique.");
    },

    async obtenir(reference) {
      let order = await repository.findByReference(reference);
      if (!order) return null;

      if (config.paymentMode === "demo" &&
          order.statut === "EN_ATTENTE" &&
          clock() - toTimestamp(order.cree_le) >= DEMO_DELAY_MS) {
        const lastDigit = order.telephone.slice(-1);
        const status = lastDigit === "0" ? "ECHEC" : lastDigit === "9" ? "EXPIRE" : "SUCCES";
        const token = status === "SUCCES" ? randomBytes(32).toString("hex") : null;
        const expiresAt = token ? new Date(clock() + TOKEN_LIFETIME_MS) : null;
        await repository.completeDemo(reference, status, token, expiresAt);
        order = await repository.findByReference(reference);
      }

      if (config.paymentMode === "saspay" &&
          order.statut === "EN_ATTENTE" &&
          order.saspay_transaction_id &&
          saspay &&
          await repository.claimSasPayVerification(reference)) {
        let status = null;
        let motif = null;
        if (order.saspay_transaction_id.startsWith(CHECKOUT_PREFIX)) {
          // Page hébergée : la session donne l’identifiant de la transaction, que
          // l’on vérifie ensuite comme un paiement (montant, devise, statut).
          // Un échec de transaction ne clôt pas la commande : le client peut
          // réessayer sur la même page SasPay tant que la session est ouverte.
          const session = await saspay.checkoutStatus(order.saspay_transaction_id);
          if (session.transactionId) {
            const payment = await saspay.verifyPayment(session.transactionId);
            assertSasPayPayment(payment, { ...order, saspay_transaction_id: session.transactionId });
            if (payment.status === "SUCCESS") status = "SUCCES";
          }
          if (!status && CLOSED_SESSION_STATUSES.has(session.status)) status = "EXPIRE";
        } else {
          const payment = await saspay.verifyPayment(order.saspay_transaction_id);
          assertSasPayPayment(payment, order);
          status = ORDER_STATUSES[payment.status] || null;
          if (status === "ECHEC" || status === "EXPIRE") {
            motif = await motifDEchec(payment, order.saspay_transaction_id);
          }
        }
        if (status) {
          const token = status === "SUCCES" ? randomBytes(32).toString("hex") : null;
          const expiresAt = token ? new Date(clock() + TOKEN_LIFETIME_MS) : null;
          await repository.completeSasPayPayment(reference, status, token, expiresAt, motif);
        }
        order = await repository.findByReference(reference);
      }

      return order;
    },

    // Bouton « Simuler le paiement » : la commande passe en SUCCES avec un
    // lien de téléchargement, sans SasPay. Renvoie la commande, ou null si elle
    // est introuvable ou déjà payée.
    async simuler(reference) {
      const token = randomBytes(32).toString("hex");
      const expiresAt = new Date(clock() + TOKEN_LIFETIME_MS);
      if (!await repository.validateManually(reference, token, expiresAt)) return null;
      return repository.findByReference(reference);
    },

    // Refus de SasPay avant tout envoi au téléphone : la commande est close.
    async marquerEchec(reference, motif) {
      return repository.completeSasPayPayment(reference, "ECHEC", null, null, motif);
    },

    async obtenirParJeton(token) {
      return repository.findByToken(token);
    },

    async enregistrerTelechargement(token) {
      return repository.incrementDownloadCount(token);
    },

    async enregistrerPaiementSasPay(reference, requestId, payment) {
      return repository.saveSasPayPayment(reference, requestId, payment.id, payment.checkout_url || null);
    },

    async traiterWebhookSasPay(eventType, payload) {
      const expectedStatus = WEBHOOK_STATUSES[eventType];
      if (!saspay || !payload?.data || !expectedStatus) {
        return false;
      }
      const paymentId = payload.data.id;
      if (typeof paymentId !== "string") return false;
      const order = await repository.findBySasPayTransactionId(paymentId);
      if (!order) return false;

      const payment = await saspay.verifyPayment(paymentId);
      assertSasPayPayment(payment, order);
      if (payment.status !== expectedStatus ||
          payload.data.status !== expectedStatus ||
          payload.data.currency !== "XAF" ||
          !sameAmount(payload.data.amount, order.montant) ||
          payload.data.country !== "CM" ||
          payload.data.network !== `${order.operateur}_cm`) {
        throw new Error("L’événement SasPay ne correspond pas au paiement vérifié.");
      }

      const status = ORDER_STATUSES[expectedStatus];
      const token = status === "SUCCES" ? randomBytes(32).toString("hex") : null;
      const expiresAt = token ? new Date(clock() + TOKEN_LIFETIME_MS) : null;
      return repository.applySasPayWebhook(
        order.reference,
        paymentId,
        status,
        eventType,
        payload,
        token,
        expiresAt
      );
    }
  };
}
