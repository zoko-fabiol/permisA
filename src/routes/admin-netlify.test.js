import assert from "node:assert/strict";
import { test } from "node:test";
import expressSession from "express-session";
import bcrypt from "bcrypt";
import serverless from "serverless-http";
import { createApp } from "../app.js";
import { normalizedEvent } from "../../netlify/functions/api.mjs";

class MemorySessionStore extends expressSession.Store {
  constructor() { super(); this.sessions = new Map(); }
  get(id, callback) { callback(null, this.sessions.get(id) || null); }
  set(id, value, callback = () => {}) { this.sessions.set(id, value); callback(); }
  destroy(id, callback = () => {}) { this.sessions.delete(id); callback(); }
  touch(id, value, callback = () => {}) { this.sessions.set(id, value); callback(); }
}

function cookieFrom(result) {
  const header = result.multiValueHeaders?.["set-cookie"]?.[0] || result.headers?.["set-cookie"];
  return String(header).split(";")[0];
}

// Événement tel que Netlify le transmet : corps de formulaire encodé en base64.
function event(method, path, { cookie, form } = {}) {
  const body = form ? new URLSearchParams(form).toString() : null;
  return normalizedEvent({
    httpMethod: method,
    path: `/.netlify/functions/api${path}`,
    rawUrl: `https://permisa.test/.netlify/functions/api${path}`,
    headers: {
      host: "permisa.test",
      "x-forwarded-proto": "https",
      "x-forwarded-for": "203.0.113.7",
      ...(cookie ? { cookie } : {}),
      ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {})
    },
    multiValueHeaders: {},
    queryStringParameters: {},
    body: body ? Buffer.from(body).toString("base64") : null,
    isBase64Encoded: Boolean(body)
  });
}

test("connexion admin via l'adaptateur Netlify : formulaire base64 décodé", async () => {
  const config = {
    nodeEnv: "production",
    sessionSecret: "test-session-secret-with-more-than-thirty-two-characters",
    adminPasswordHash: await bcrypt.hash("admin-secret", 4),
    siteUrl: "https://permisa.test",
    paymentMode: "saspay",
    price: 1000
  };
  const repository = {
    async listOrders() { return []; },
    async getSalesSummary() { return { ventes: 0, total_fcfa: 0 }; }
  };
  const app = createApp({ config, commandes: {}, repository, sessionStore: new MemorySessionStore(), serveStatic: false });
  const handle = serverless(app);

  const login = await handle(event("GET", "/admin"), {});
  assert.equal(login.statusCode, 200);
  const cookie = cookieFrom(login);
  const csrf = login.body.match(/name="_csrf" value="([^"]+)"/)[1];

  const badCsrf = await handle(event("POST", "/admin/connexion", { cookie, form: { _csrf: "faux", password: "x" } }), {});
  assert.equal(badCsrf.statusCode, 403);

  const badPassword = await handle(event("POST", "/admin/connexion", { cookie, form: { _csrf: csrf, password: "mauvais" } }), {});
  assert.equal(badPassword.statusCode, 401);

  const ok = await handle(event("POST", "/admin/connexion", { cookie, form: { _csrf: csrf, password: "admin-secret" } }), {});
  assert.equal(ok.statusCode, 303);
  assert.match(cookieFrom(ok), /^flashbb\.sid=/);
});

test("l'IP du client vient de l'en-tête Netlify, pas d'un x-forwarded-for fourni par le client", () => {
  const base = { httpMethod: "GET", path: "/.netlify/functions/api/healthz", headers: {} };
  const netlify = normalizedEvent({ ...base, headers: { "x-nf-client-connection-ip": "198.51.100.4", "x-forwarded-for": "10.0.0.1" } });
  assert.equal(netlify.requestContext.identity.sourceIp, "198.51.100.4");
  assert.equal(netlify.headers["x-forwarded-for"], undefined);
  const forwarded = normalizedEvent({ ...base, headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1" } });
  assert.equal(forwarded.requestContext.identity.sourceIp, "203.0.113.7");
  assert.equal(normalizedEvent(base).requestContext.identity.sourceIp, "0.0.0.0");
});
