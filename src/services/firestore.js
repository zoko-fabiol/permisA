import { createHash } from "node:crypto";
import { AggregateField, Timestamp } from "firebase-admin/firestore";
import session from "express-session";

const ORDERS = "commandes";
const REQUEST_IDS = "request_ids";
const DOWNLOAD_TOKENS = "jetons_telechargement";
const ADMIN_SESSIONS = "admin_sessions";
const WEBHOOK_EVENTS = "evenements_paiement";

function orderFromSnapshot(snapshot) {
  if (!snapshot.exists) return null;
  const data = snapshot.data();
  return {
    ...data,
    reference: snapshot.id,
    requestId: data.client_request_id || undefined
  };
}

function dateToTimestamp(value) {
  return value ? Timestamp.fromDate(value instanceof Date ? value : new Date(value)) : null;
}

function dateMillis(value) {
  if (value && typeof value.toDate === "function") return value.toDate().getTime();
  if (value instanceof Date) return value.getTime();
  return Date.parse(value);
}

function sessionDocumentId(sessionId) {
  return createHash("sha256").update(sessionId).digest("hex");
}

function sessionExpiration(sessionData) {
  const expires = sessionData.cookie?.expires;
  if (expires) return Timestamp.fromDate(new Date(expires));
  const maxAge = sessionData.cookie?.originalMaxAge;
  return Timestamp.fromMillis(Date.now() + (Number.isFinite(maxAge) ? maxAge : 8 * 60 * 60 * 1000));
}

export function createFirestoreRepository(db) {
  const orders = db.collection(ORDERS);
  const requestIds = db.collection(REQUEST_IDS);
  const tokens = db.collection(DOWNLOAD_TOKENS);

  function applyOrderUpdate(transaction, orderRef, reference, status, token, expiresAt, motif = null) {
    const tokenRef = token ? tokens.doc(token) : null;
    if (tokenRef) transaction.create(tokenRef, { reference, cree_le: Timestamp.now() });
    transaction.update(orderRef, {
      statut: status,
      jeton_telechargement: token,
      jeton_expire_le: dateToTimestamp(expiresAt),
      motif_echec: motif || null,
      maj_le: Timestamp.now()
    });
  }

  async function completeOrder(reference, status, token, expiresAt, motif = null) {
    const orderRef = orders.doc(reference);
    return db.runTransaction(async transaction => {
      const snapshot = await transaction.get(orderRef);
      if (!snapshot.exists || snapshot.get("statut") !== "EN_ATTENTE") return false;
      applyOrderUpdate(transaction, orderRef, reference, status, token, expiresAt, motif);
      return true;
    });
  }

  return {
    async insert(order) {
      const orderRef = orders.doc(order.reference);
      const requestRef = requestIds.doc(order.requestId);
      await db.runTransaction(async transaction => {
        const existing = await transaction.get(requestRef);
        if (existing.exists) {
          const error = new Error("Cette requête de paiement existe déjà.");
          error.code = "ER_DUP_ENTRY";
          throw error;
        }
        transaction.create(orderRef, {
          reference: order.reference,
          client_request_id: order.requestId,
          nom: order.nom,
          email: order.email || null,
          telephone: order.telephone,
          operateur: order.operateur,
          montant: order.montant,
          devise: "XAF",
          statut: "EN_ATTENTE",
          saspay_transaction_id: null,
          saspay_checkout_url: null,
          saspay_verifie_le: null,
          jeton_telechargement: null,
          jeton_expire_le: null,
          nb_telechargements: 0,
          ip: order.ip || null,
          user_agent: order.userAgent || "",
          cree_le: Timestamp.now(),
          maj_le: Timestamp.now()
        });
        transaction.create(requestRef, { reference: order.reference, cree_le: Timestamp.now() });
      });
    },

    async findByClientRequestId(requestId) {
      const snapshot = await requestIds.doc(requestId).get();
      if (!snapshot.exists) return null;
      return this.findByReference(snapshot.get("reference"));
    },

    async findByReference(reference) {
      return orderFromSnapshot(await orders.doc(reference).get());
    },

    async findByToken(token) {
      const tokenSnapshot = await tokens.doc(token).get();
      if (!tokenSnapshot.exists) return null;
      const order = await this.findByReference(tokenSnapshot.get("reference"));
      if (!order || order.jeton_telechargement !== token) return null;
      return order;
    },

    async completeDemo(reference, status, token, expiresAt) {
      return completeOrder(reference, status, token, expiresAt);
    },

    async incrementDownloadCount(token) {
      const tokenRef = tokens.doc(token);
      return db.runTransaction(async transaction => {
        const tokenSnapshot = await transaction.get(tokenRef);
        if (!tokenSnapshot.exists) return false;
        const orderRef = orders.doc(tokenSnapshot.get("reference"));
        const orderSnapshot = await transaction.get(orderRef);
        if (!orderSnapshot.exists) return false;
        const order = orderSnapshot.data();
        if (order.jeton_telechargement !== token ||
            order.statut !== "SUCCES" ||
            !order.jeton_expire_le ||
            order.jeton_expire_le.toMillis() <= Date.now() ||
            Number(order.nb_telechargements) >= 5) {
          return false;
        }
        transaction.update(orderRef, {
          nb_telechargements: Number(order.nb_telechargements) + 1,
          maj_le: Timestamp.now()
        });
        return true;
      });
    },

    async listOrders(filters) {
      let query = orders;
      if (filters.status) query = query.where("statut", "==", filters.status);
      if (filters.search) {
        const search = filters.search;
        const [referenceResults, phoneResults] = await Promise.all(
          ["reference", "telephone"].map(field =>
            query
              .where(field, ">=", search)
              .where(field, "<=", `${search}\uf8ff`)
              .orderBy(field, "asc")
              .limit(500)
              .get()
          )
        );
        const matches = new Map();
        for (const snapshot of [...referenceResults, ...phoneResults]) {
          for (const document of snapshot.docs) {
            const order = orderFromSnapshot(document);
            const createdAt = dateMillis(order.cree_le);
            if (filters.from && createdAt < Date.parse(`${filters.from}T00:00:00Z`)) continue;
            if (filters.to && createdAt >= Date.parse(`${filters.to}T00:00:00Z`) + 86400000) continue;
            matches.set(order.reference, order);
          }
        }
        return [...matches.values()]
          .sort((left, right) => dateMillis(right.cree_le) - dateMillis(left.cree_le))
          .slice(0, 200);
      }

      if (filters.from) query = query.where("cree_le", ">=", Timestamp.fromDate(new Date(`${filters.from}T00:00:00Z`)));
      if (filters.to) {
        const endOfRange = new Date(`${filters.to}T00:00:00Z`);
        endOfRange.setUTCDate(endOfRange.getUTCDate() + 1);
        query = query.where("cree_le", "<", Timestamp.fromDate(endOfRange));
      }
      const snapshot = await query.orderBy("cree_le", "desc").limit(200).get();
      return snapshot.docs.map(orderFromSnapshot);
    },

    async getSalesSummary() {
      const snapshot = await orders
        .where("statut", "==", "SUCCES")
        .aggregate({
          ventes: AggregateField.count(),
          total_fcfa: AggregateField.sum("montant")
        })
        .get();
      const data = snapshot.data();
      return { ventes: data.ventes || 0, total_fcfa: data.total_fcfa || 0 };
    },

    async regenerateDownloadToken(reference, token) {
      return db.runTransaction(async transaction => {
        const orderRef = orders.doc(reference);
        const snapshot = await transaction.get(orderRef);
        if (!snapshot.exists || snapshot.get("statut") !== "SUCCES") return false;
        const oldToken = snapshot.get("jeton_telechargement");
        if (oldToken) transaction.delete(tokens.doc(oldToken));
        transaction.create(tokens.doc(token), { reference, cree_le: Timestamp.now() });
        transaction.update(orderRef, {
          jeton_telechargement: token,
          jeton_expire_le: Timestamp.fromMillis(Date.now() + 72 * 60 * 60 * 1000),
          nb_telechargements: 0,
          maj_le: Timestamp.now()
        });
        return true;
      });
    },

    // Validation par l'administrateur (paiement reçu hors SasPay, ou essai).
    async validateManually(reference, token, expiresAt) {
      return db.runTransaction(async transaction => {
        const orderRef = orders.doc(reference);
        const snapshot = await transaction.get(orderRef);
        if (!snapshot.exists || !["EN_ATTENTE", "ECHEC", "EXPIRE"].includes(snapshot.get("statut"))) return false;
        applyOrderUpdate(transaction, orderRef, reference, "SUCCES", token, expiresAt);
        transaction.update(orderRef, { nb_telechargements: 0, valide_manuellement: true });
        return true;
      });
    },

    async saveSasPayPayment(reference, requestId, transactionId, checkoutUrl) {
      return db.runTransaction(async transaction => {
        const orderRef = orders.doc(reference);
        const snapshot = await transaction.get(orderRef);
        if (!snapshot.exists ||
            snapshot.get("client_request_id") !== requestId ||
            snapshot.get("statut") !== "EN_ATTENTE" ||
            (snapshot.get("saspay_transaction_id") &&
             snapshot.get("saspay_transaction_id") !== transactionId)) {
          return false;
        }
        transaction.update(orderRef, {
          saspay_transaction_id: transactionId,
          saspay_checkout_url: checkoutUrl,
          maj_le: Timestamp.now()
        });
        return true;
      });
    },

    async findBySasPayTransactionId(transactionId) {
      const snapshot = await orders
        .where("saspay_transaction_id", "==", transactionId)
        .limit(1)
        .get();
      return snapshot.empty ? null : orderFromSnapshot(snapshot.docs[0]);
    },

    async claimSasPayVerification(reference) {
      return db.runTransaction(async transaction => {
        const orderRef = orders.doc(reference);
        const snapshot = await transaction.get(orderRef);
        if (!snapshot.exists ||
            snapshot.get("statut") !== "EN_ATTENTE" ||
            !snapshot.get("saspay_transaction_id")) {
          return false;
        }
        const lastVerification = snapshot.get("saspay_verifie_le");
        if (lastVerification && lastVerification.toMillis() > Date.now() - 4000) return false;
        transaction.update(orderRef, {
          saspay_verifie_le: Timestamp.now(),
          maj_le: Timestamp.now()
        });
        return true;
      });
    },

    async completeSasPayPayment(reference, status, token, expiresAt, motif = null) {
      return completeOrder(reference, status, token, expiresAt, motif);
    },

    async applySasPayWebhook(reference, transactionId, status, eventType, payload, token, expiresAt) {
      const orderRef = orders.doc(reference);
      const eventId = createHash("sha256")
        .update(`${transactionId}.${eventType}`)
        .digest("hex");
      const eventRef = db.collection(WEBHOOK_EVENTS).doc(eventId);
      return db.runTransaction(async transaction => {
        const orderSnapshot = await transaction.get(orderRef);
        const eventSnapshot = await transaction.get(eventRef);
        if (!orderSnapshot.exists ||
            orderSnapshot.get("saspay_transaction_id") !== transactionId) {
          return false;
        }
        if (eventSnapshot.exists || orderSnapshot.get("statut") !== "EN_ATTENTE") return true;
        transaction.create(eventRef, {
          reference,
          type: eventType,
          charge_utile_json: payload,
          recu_le: Timestamp.now()
        });
        applyOrderUpdate(transaction, orderRef, reference, status, token, expiresAt);
        return true;
      });
    }
  };
}

export class FirestoreSessionStore extends session.Store {
  constructor(db) {
    super();
    this.sessions = db.collection(ADMIN_SESSIONS);
  }

  get(sessionId, callback) {
    this.sessions.doc(sessionDocumentId(sessionId)).get()
      .then(snapshot => {
        if (!snapshot.exists || snapshot.get("expires_at").toMillis() <= Date.now()) {
          return callback(null, null);
        }
        callback(null, snapshot.get("session_data"));
      })
      .catch(callback);
  }

  set(sessionId, sessionData, callback = () => {}) {
    this.sessions.doc(sessionDocumentId(sessionId)).set({
      session_id: sessionId,
      session_data: JSON.parse(JSON.stringify(sessionData)),
      expires_at: sessionExpiration(sessionData),
      maj_le: Timestamp.now()
    }).then(() => callback()).catch(callback);
  }

  destroy(sessionId, callback = () => {}) {
    this.sessions.doc(sessionDocumentId(sessionId)).delete()
      .then(() => callback()).catch(callback);
  }

  touch(sessionId, sessionData, callback = () => {}) {
    this.sessions.doc(sessionDocumentId(sessionId)).update({
      expires_at: sessionExpiration(sessionData),
      maj_le: Timestamp.now()
    }).then(() => callback()).catch(callback);
  }
}
