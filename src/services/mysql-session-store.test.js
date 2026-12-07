import assert from "node:assert/strict";
import { test } from "node:test";
import { MySQLSessionStore } from "./mysql-session-store.js";

test("charge et décode une session stockée en JSON dans MySQL", async () => {
  const calls = [];
  const pool = {
    async execute(sql, values) {
      calls.push({ sql, values });
      return [[{ session_data: '{"adminAuthenticated":true}' }]];
    }
  };
  const store = new MySQLSessionStore(pool);
  const result = await new Promise((resolve, reject) => {
    store.get("session-id", (error, value) => error ? reject(error) : resolve(value));
  });

  assert.deepEqual(result, { adminAuthenticated: true });
  assert.match(calls[0].sql, /expires_at > UTC_TIMESTAMP/);
  assert.deepEqual(calls[0].values, ["session-id"]);
});

test("enregistre et renouvelle la durée d'expiration des sessions", async () => {
  const calls = [];
  const pool = {
    async execute(sql, values) {
      calls.push({ sql, values });
      return [{ affectedRows: 1 }];
    }
  };
  const store = new MySQLSessionStore(pool);
  const value = { cookie: { expires: new Date("2026-03-01T12:00:00Z") }, csrfToken: "token" };

  await new Promise((resolve, reject) => store.set("session-id", value, error => error ? reject(error) : resolve()));
  await new Promise((resolve, reject) => store.touch("session-id", value, error => error ? reject(error) : resolve()));

  assert.match(calls[0].sql, /ON DUPLICATE KEY UPDATE/);
  assert.deepEqual(JSON.parse(calls[0].values[1]), JSON.parse(JSON.stringify(value)));
  assert.equal(calls[0].values[2].toISOString(), value.cookie.expires.toISOString());
  assert.match(calls[1].sql, /SET expires_at = \?/);
  assert.equal(calls[1].values[1], "session-id");
});

test("supprime les sessions arrivées à expiration", async () => {
  let executedSql = "";
  const store = new MySQLSessionStore({
    async execute(sql) {
      executedSql = sql;
      return [{ affectedRows: 2 }];
    }
  });

  assert.equal(await store.clearExpired(), 2);
  assert.match(executedSql, /expires_at <= UTC_TIMESTAMP/);
});
