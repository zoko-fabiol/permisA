import assert from "node:assert/strict";
import { test } from "node:test";
import { createFirestoreRateLimiters } from "./firestore-rate-limit.js";

function createMemoryDb() {
  const documents = new Map();
  return {
    documents,
    collection(name) {
      return {
        doc(id) {
          const key = `${name}/${id}`;
          return { key };
        }
      };
    },
    async runTransaction(callback) {
      return callback({
        async get(reference) {
          const value = documents.get(reference.key);
          return {
            exists: Boolean(value),
            get: field => value?.[field]
          };
        },
        set(reference, value) {
          documents.set(reference.key, value);
        },
        update(reference, value) {
          documents.set(reference.key, { ...documents.get(reference.key), ...value });
        }
      });
    }
  };
}

async function invoke(middleware, request) {
  let nextCalled = false;
  let nextError;
  let statusCode = 200;
  let body;
  await middleware(request, {
    status(code) {
      statusCode = code;
      return this;
    },
    json(value) {
      body = value;
      return this;
    }
  }, error => {
    nextCalled = !error;
    nextError = error;
  });
  if (nextError) throw nextError;
  return { statusCode, body, nextCalled };
}

test("applique les limites IP et téléphone sur des compteurs Firestore distincts", async () => {
  const limiters = createFirestoreRateLimiters(createMemoryDb(), "test-secret");
  const request = { ip: "198.51.100.10", body: { telephone: "612345678" } };

  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await invoke(limiters.byIp, request)).nextCalled, true);
  }
  const blockedIp = await invoke(limiters.byIp, request);
  assert.equal(blockedIp.statusCode, 429);
  assert.match(blockedIp.body.message, /connexion/);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    assert.equal((await invoke(limiters.byTelephone, request)).nextCalled, true);
  }
  const blockedPhone = await invoke(limiters.byTelephone, request);
  assert.equal(blockedPhone.statusCode, 429);
  assert.match(blockedPhone.body.message, /numéro/);
});

test("la limite téléphonique expire et les erreurs Firestore sont transmises à Express", async () => {
  const db = createMemoryDb();
  const limiters = createFirestoreRateLimiters(db, "test-secret");
  const request = { ip: "198.51.100.11", body: { telephone: "612345679" } };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await invoke(limiters.byTelephone, request);
  }
  const phoneLimit = [...db.documents.entries()].find(([key]) => key.startsWith("rate_limits/"));
  phoneLimit[1].expires_at = { toMillis: () => Date.now() - 1 };
  assert.equal((await invoke(limiters.byTelephone, request)).nextCalled, true);

  const failingDb = {
    collection() {
      return { doc: () => ({}) };
    },
    async runTransaction() {
      throw new Error("Firestore indisponible");
    }
  };
  let forwarded;
  await createFirestoreRateLimiters(failingDb, "test-secret").byIp(
    { ip: "198.51.100.12" },
    {},
    error => { forwarded = error; }
  );
  assert.match(forwarded.message, /Firestore indisponible/);
});
