import { readFileSync } from "node:fs";
import path from "node:path";
import { Router } from "express";

const ERROR_VIEW = readFileSync(path.resolve(process.cwd(), "vues", "erreur-telechargement.html"), "utf8");
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[character]);
}

function erreurHtml(response, config, status, message, reference = "") {
  const contact = new URL(`https://wa.me/${config.sellerWhatsApp}`);
  const contactMessage = `Bonjour, j’ai un problème de téléchargement. Référence : ${reference || "inconnue"}`;
  contact.searchParams.set("text", contactMessage);
  const page = ERROR_VIEW
    .replace("{{MESSAGE}}", escapeHtml(message))
    .replace("{{REFERENCE}}", reference ? `Référence : ${escapeHtml(reference)}` : "")
    .replace("{{WHATSAPP_URL}}", escapeHtml(contact.toString()));

  return response
    .status(status)
    .set("Cache-Control", "no-store")
    .type("html")
    .send(page);
}

function timestamp(value) {
  if (value instanceof Date) return value.getTime();
  if (value && typeof value.toDate === "function") return value.toDate().getTime();
  return Date.parse(value);
}

export function createDownloadRouter({ config, commandes, livraison }) {
  const router = Router();

  router.get("/", async (request, response) => {
    const token = request.query.t;
    if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) {
      return erreurHtml(response, config, 404, "Le lien de téléchargement est invalide.");
    }

    let order;
    try {
      order = await commandes.obtenirParJeton(token);
    } catch (error) {
      console.error("Recherche du jeton de téléchargement impossible :", error);
      return erreurHtml(response, config, 500, "Une erreur est survenue. Réessayez ou contactez le vendeur.");
    }

    if (!order) return erreurHtml(response, config, 404, "Ce lien de téléchargement est introuvable.");
    if (order.statut !== "SUCCES") {
      return erreurHtml(response, config, 403, "Le paiement de cette commande n’est pas confirmé.", order.reference);
    }
    if (!order.jeton_expire_le || timestamp(order.jeton_expire_le) <= Date.now()) {
      return erreurHtml(response, config, 410, "Ce lien de téléchargement a expiré.", order.reference);
    }
    if (Number(order.nb_telechargements) >= 5) {
      return erreurHtml(response, config, 403, "La limite de cinq téléchargements a été atteinte.", order.reference);
    }

    let pdf;
    try {
      pdf = await livraison.personnaliser({
        nom: order.nom,
        telephone: order.telephone,
        reference: order.reference
      });
    } catch (error) {
      console.error("Personnalisation du PDF impossible :", error);
      return erreurHtml(response, config, 500, "La préparation du fichier a échoué. Contactez le vendeur.", order.reference);
    }

    try {
      const counted = await commandes.enregistrerTelechargement(token);
      if (!counted) {
        return erreurHtml(response, config, 403, "La limite de téléchargements a été atteinte ou le lien a expiré.", order.reference);
      }
    } catch (error) {
      console.error("Comptage du téléchargement impossible :", error);
      return erreurHtml(response, config, 500, "La préparation du téléchargement a échoué. Contactez le vendeur.", order.reference);
    }

    return response
      .status(200)
      .set({
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="Permis-A-moto-Cameroun.pdf"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
      })
      .send(pdf);
  });

  return router;
}
