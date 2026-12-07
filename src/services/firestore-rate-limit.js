import { createHmac } from "node:crypto";
import { Timestamp } from "firebase-admin/firestore";

const WINDOW_MS = 10 * 60 * 1000;

function createLimiter(db, { key, namespace, limit, message, secret }) {
  const collection = db.collection("rate_limits");
  return async (request, response, next) => {
    const rawKey = key(request);
    const id = createHmac("sha256", secret)
      .update(`${namespace}:${rawKey}`)
      .digest("hex");
    const reference = collection.doc(id);

    try {
      const allowed = await db.runTransaction(async transaction => {
        const snapshot = await transaction.get(reference);
        const now = Date.now();
        const expiration = snapshot.exists ? snapshot.get("expires_at").toMillis() : 0;
        if (!snapshot.exists || expiration <= now) {
          transaction.set(reference, {
            namespace,
            count: 1,
            expires_at: Timestamp.fromMillis(now + WINDOW_MS)
          });
          return true;
        }
        if (snapshot.get("count") >= limit) return false;
        transaction.update(reference, {
          count: snapshot.get("count") + 1
        });
        return true;
      });

      if (!allowed) {
        return response.status(429).json({ message });
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

export function createFirestoreRateLimiters(db, secret) {
  return Object.freeze({
    byIp: createLimiter(db, {
      key: request => request.ip,
      namespace: "ip",
      limit: 5,
      message: "Trop de tentatives depuis cette connexion. Réessayez dans 10 minutes.",
      secret
    }),
    byTelephone: createLimiter(db, {
      key: request => request.body?.telephone || request.ip,
      namespace: "telephone",
      limit: 3,
      message: "Trop de tentatives pour ce numéro. Réessayez dans 10 minutes.",
      secret
    })
  });
}
