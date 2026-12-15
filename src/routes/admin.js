import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import express from "express";
import session from "express-session";
import rateLimit from "express-rate-limit";
import bcrypt from "bcrypt";

const ROOT = process.cwd();
const LOGIN_VIEW = readFileSync(path.join(ROOT, "vues", "admin", "connexion.html"), "utf8");
const ORDERS_VIEW = readFileSync(path.join(ROOT, "vues", "admin", "commandes.html"), "utf8");
const STATUSES = ["EN_ATTENTE", "SUCCES", "ECHEC", "EXPIRE"];
const STATUS_LABELS = {
  EN_ATTENTE: "En attente",
  SUCCES: "Succès",
  ECHEC: "Échec",
  EXPIRE: "Expiré"
};
const SESSION_COOKIE = "flashbb.sid";
const REFERENCE = /^PMA-[A-Z0-9-]{8,20}$/;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[character]);
}

function csrfToken(request) {
  if (!request.session.csrfToken) {
    request.session.csrfToken = randomBytes(32).toString("hex");
  }
  return request.session.csrfToken;
}

function validCsrf(request) {
  const expected = request.session.csrfToken;
  const supplied = request.get("x-csrf-token") || request.body?._csrf;
  if (typeof expected !== "string" || typeof supplied !== "string") return false;
  const expectedBuffer = Buffer.from(expected);
  const suppliedBuffer = Buffer.from(supplied);
  return expectedBuffer.length === suppliedBuffer.length &&
    timingSafeEqual(expectedBuffer, suppliedBuffer);
}

function renderLogin(request, response, error = "") {
  const errorHtml = error ? `<p role="alert">${escapeHtml(error)}</p>` : "";
  response
    .set("Cache-Control", "no-store")
    .type("html")
    .send(LOGIN_VIEW.replace("{{CSRF}}", escapeHtml(csrfToken(request))).replace("{{ERREUR}}", errorHtml));
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseFilters(query) {
  const status = typeof query.status === "string" ? query.status : "";
  const from = typeof query.from === "string" ? query.from : "";
  const to = typeof query.to === "string" ? query.to : "";
  const search = typeof query.search === "string" ? query.search.trim() : "";
  if (status && !STATUSES.includes(status)) throw new Error("Le filtre de statut est invalide.");
  if (from && !validDate(from)) throw new Error("La date de début est invalide.");
  if (to && !validDate(to)) throw new Error("La date de fin est invalide.");
  if (from && to && from > to) throw new Error("La date de début doit précéder la date de fin.");
  if (search.length > 100) throw new Error("La recherche ne peut pas dépasser 100 caractères.");
  return { status, from, to, search };
}

function selectedOption(value, current) {
  return `<option value="${escapeHtml(value)}"${value === current ? " selected" : ""}>${escapeHtml(STATUS_LABELS[value])}</option>`;
}

function formatDate(value) {
  if (value && typeof value.toDate === "function") value = value.toDate();
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("fr-FR", { timeZone: "UTC" });
}

function renderOrders(request, response, repository, filters, notice = "", downloadUrl = "") {
  const csrf = escapeHtml(csrfToken(request));
  return Promise.all([
    repository.listOrders({
      status: filters.status || null,
      from: filters.from || null,
      to: filters.to || null,
      search: filters.search || null
    }),
    repository.getSalesSummary()
  ]).then(([orders, summary]) => {
    const rows = orders.map(order => {
      const reference = escapeHtml(order.reference);
      const action = order.statut === "SUCCES"
        ? { chemin: "renvoyer", libelle: "Régénérer le lien" }
        : { chemin: "valider", libelle: "Valider le paiement" };
      const resendForm = `<form method="post" action="/admin/commandes/${encodeURIComponent(order.reference)}/${action.chemin}"><input type="hidden" name="_csrf" value="${csrf}"><button type="submit">${action.libelle}</button></form>`;
      return `<tr><td>${reference}</td><td>${escapeHtml(formatDate(order.cree_le))}</td><td>${escapeHtml(order.nom)}</td><td>${escapeHtml(order.telephone)}</td><td>${escapeHtml(order.operateur)}</td><td>${escapeHtml(order.montant)} ${escapeHtml(order.devise)}</td><td>${escapeHtml(STATUS_LABELS[order.statut] || order.statut)}</td><td>${escapeHtml(order.nb_telechargements)}</td><td>${resendForm}</td></tr>`;
    }).join("");
    const options = `<option value="">Tous les statuts</option>${STATUSES.map(value => selectedOption(value, filters.status)).join("")}`;
    const noticeHtml = notice ? `<p role="status">${escapeHtml(notice)}</p>` : "";
    const linkHtml = downloadUrl
      ? `<p>Le nouveau lien est prêt : <a href="${escapeHtml(downloadUrl)}">Télécharger le guide</a></p>`
      : "";
    const page = ORDERS_VIEW
      .replace("{{CSRF}}", csrf)
      .replace("{{VENTES}}", escapeHtml(summary.ventes))
      .replace("{{TOTAL}}", escapeHtml(Number(summary.total_fcfa).toLocaleString("fr-FR")))
      .replace("{{OPTIONS_STATUT}}", options)
      .replace("{{DATE_DEBUT}}", escapeHtml(filters.from))
      .replace("{{DATE_FIN}}", escapeHtml(filters.to))
      .replace("{{RECHERCHE}}", escapeHtml(filters.search))
      .replace("{{AVIS}}", `${noticeHtml}${linkHtml}`)
      .replace("{{LIGNES}}", rows || '<tr><td colspan="9">Aucune commande trouvée.</td></tr>');
    return response.set("Cache-Control", "no-store").type("html").send(page);
  });
}

export function createAdminRouter({ config, repository, sessionStore }) {
  const router = express.Router();
  router.use(session({
    name: SESSION_COOKIE,
    secret: config.sessionSecret,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      secure: config.nodeEnv === "production",
      sameSite: "strict",
      maxAge: 8 * 60 * 60 * 1000
    }
  }));
  // Sur Netlify, serverless-http remet le corps sous forme de Buffer, que
  // express.urlencoded ignore : on le décode ici (même limite de 10 Ko).
  router.use((request, response, next) => {
    if (!Buffer.isBuffer(request.body) || !request.is("application/x-www-form-urlencoded")) return next();
    if (request.body.length > 10 * 1024) return response.status(413).type("text").send("Requête trop volumineuse.");
    request.body = Object.fromEntries(new URLSearchParams(request.body.toString("utf8")));
    return next();
  });
  router.use(express.urlencoded({ extended: false, limit: "10kb" }));
  router.use((request, response, next) => {
    response.set("X-Content-Type-Options", "nosniff");
    response.set("X-Frame-Options", "DENY");
    response.set("Referrer-Policy", "no-referrer");
    response.set("Content-Security-Policy", "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    next();
  });
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: "Trop de tentatives de connexion. Réessayez plus tard."
  });

  router.get("/", async (request, response, next) => {
    if (request.session.adminAuthenticated !== true) return renderLogin(request, response);
    let filters;
    try {
      filters = parseFilters(request.query);
    } catch (error) {
      return response.status(400).type("text").send(error.message);
    }
    try {
      await renderOrders(request, response, repository, filters);
    } catch (error) {
      next(error);
    }
  });

  router.post("/connexion", loginLimiter, async (request, response, next) => {
    try {
      if (!validCsrf(request)) return response.status(403).type("text").send("Requête invalide. Rechargez la page.");
      const password = typeof request.body.password === "string" ? request.body.password : "";
      const matches = password.length <= 200 && await bcrypt.compare(password, config.adminPasswordHash);
      if (!matches) return response.status(401).type("html").send(
        LOGIN_VIEW.replace("{{CSRF}}", escapeHtml(csrfToken(request)))
          .replace("{{ERREUR}}", "<p role=\"alert\">Mot de passe incorrect.</p>")
      );
      request.session.regenerate(error => {
        if (error) return next(error);
        request.session.adminAuthenticated = true;
        request.session.csrfToken = randomBytes(32).toString("hex");
        request.session.save(saveError => {
          if (saveError) return next(saveError);
          response.redirect(303, "/admin");
        });
      });
    } catch (error) {
      next(error);
    }
  });

  router.post("/deconnexion", (request, response, next) => {
    if (!validCsrf(request)) return response.status(403).type("text").send("Requête invalide. Rechargez la page.");
    request.session.destroy(error => {
      if (error) return next(error);
      response.clearCookie(SESSION_COOKIE, {
        httpOnly: true,
        secure: config.nodeEnv === "production",
        sameSite: "strict"
      });
      response.redirect(303, "/admin");
    });
  });

  router.post("/commandes/:reference/renvoyer", async (request, response, next) => {
    if (request.session.adminAuthenticated !== true) return response.status(401).type("text").send("Authentification requise.");
    if (!validCsrf(request)) return response.status(403).type("text").send("Requête invalide. Rechargez la page.");
    if (!REFERENCE.test(request.params.reference)) {
      return response.status(400).type("text").send("Référence invalide.");
    }
    try {
      const token = randomBytes(32).toString("hex");
      const renewed = await repository.regenerateDownloadToken(request.params.reference, token);
      const filters = { status: "", from: "", to: "", search: "" };
      if (!renewed) {
        response.status(404);
        return await renderOrders(request, response, repository, filters, "Commande payée introuvable.");
      }
      const url = new URL("/telecharger", config.siteUrl);
      url.searchParams.set("t", token);
      return await renderOrders(request, response, repository, filters, "Le lien de téléchargement a été régénéré.", url.toString());
    } catch (error) {
      next(error);
    }
  });

  // Paiement reçu hors SasPay (ou essai) : la commande passe en SUCCES et un
  // lien de téléchargement est créé. Renvoie le lien, ou null si la commande
  // est introuvable ou déjà payée.
  async function validerCommande(reference) {
    const token = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);
    if (!await repository.validateManually(reference, token, expiresAt)) return null;
    const url = new URL("/telecharger", config.siteUrl);
    url.searchParams.set("t", token);
    return url.toString();
  }

  router.post("/commandes/:reference/valider", async (request, response, next) => {
    if (request.session.adminAuthenticated !== true) return response.status(401).type("text").send("Authentification requise.");
    if (!validCsrf(request)) return response.status(403).type("text").send("Requête invalide. Rechargez la page.");
    if (!REFERENCE.test(request.params.reference)) {
      return response.status(400).type("text").send("Référence invalide.");
    }
    try {
      const lien = await validerCommande(request.params.reference);
      const filters = { status: "", from: "", to: "", search: "" };
      if (!lien) {
        response.status(404);
        return await renderOrders(request, response, repository, filters, "Commande introuvable ou déjà payée.");
      }
      return await renderOrders(request, response, repository, filters, "Paiement validé manuellement.", lien);
    } catch (error) {
      next(error);
    }
  });

  // Simulation depuis la page d'achat : la page demande d'abord si un
  // administrateur est connecté dans ce navigateur (jeton CSRF en retour),
  // puis valide la commande en cours. Les clients reçoivent 401 et ne voient
  // jamais le bouton.
  router.get("/essai", (request, response) => {
    response.set("Cache-Control", "no-store");
    if (request.session.adminAuthenticated !== true) return response.status(401).json({ admin: false });
    return response.json({ admin: true, csrf: csrfToken(request) });
  });

  router.post("/commandes/:reference/simuler", async (request, response, next) => {
    response.set("Cache-Control", "no-store");
    if (request.session.adminAuthenticated !== true) return response.status(401).json({ message: "Connexion administrateur requise." });
    if (!validCsrf(request)) return response.status(403).json({ message: "Session administrateur expirée. Rechargez la page." });
    const reference = request.params.reference;
    if (!REFERENCE.test(reference)) return response.status(400).json({ message: "Référence invalide." });
    try {
      const lien = await validerCommande(reference);
      if (!lien) return response.status(404).json({ message: "Commande introuvable ou déjà payée." });
      return response.json({ reference, statut: "SUCCES", lienTelechargement: lien });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
