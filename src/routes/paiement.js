import { Router } from "express";
import { z } from "zod";
import { limiteParIp, limiteParTelephone } from "../middlewares/limite-requetes.js";
import { CHECKOUT_PREFIX } from "../services/saspay.js";
import { MESSAGES_MOTIFS, messageDuStatut, motifDeCreation } from "../services/motifs-paiement.js";

const commandeSchema = z.object({
  nom: z.string().trim().min(2, "Indiquez votre nom.").max(60, "Le nom est trop long."),
  telephone: z.string().regex(/^6\d{8}$/, "Le numéro doit contenir 9 chiffres et commencer par 6."),
  operateur: z.enum(["mtn", "orange"]),
  email: z.union([z.string().trim().email().max(254), z.literal("")]).optional(),
  requestId: z.string().uuid().optional()
});

const referenceSchema = z.string().regex(/^PMA-\d{6}-[A-Z0-9]{5}$/);

function downloadUrl(config, token) {
  return new URL(`/telecharger?t=${encodeURIComponent(token)}`, config.siteUrl).toString();
}

export function createPaymentRouter({ config, commandes, saspay = null, rateLimiters = null }) {
  const router = Router();
  const limitByIp = rateLimiters?.byIp || limiteParIp;
  const limitByTelephone = rateLimiters?.byTelephone || limiteParTelephone;

  router.post("/initier", limitByIp, (request, response, next) => {
    const parsed = commandeSchema.safeParse(request.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const fieldLabels = {
        nom: "nom",
        telephone: "numéro de téléphone",
        operateur: "opérateur",
        email: "adresse e-mail",
        requestId: "identifiant de requête"
      };
      const missingField = issue?.input === undefined
        ? fieldLabels[issue.path[0]]
        : null;
      return response.status(400).json({
        message: missingField
          ? `Le champ « ${missingField} » n’a pas été transmis. Rechargez la page et vérifiez-le.`
          : issue?.message || "Les informations du paiement sont invalides."
      });
    }
    request.commandeValidee = parsed.data;
    return next();
  }, limitByTelephone, async (request, response, next) => {
    if (config.paymentMode === "saspay" && !saspay) {
      return response.status(503).json({ message: "Le service SasPay n’est pas configuré." });
    }
    // Comme CSW-Arcade : un seul nom et un e-mail vide sont acceptés ; le
    // client SasPay complète le prénom et un e-mail de repli.

    try {
      const order = await commandes.creer({
        ...request.commandeValidee,
        ip: request.ip,
        userAgent: request.get("user-agent") || ""
      });
      if (config.paymentMode === "saspay") {
        // Même requestId rejoué alors qu’une page SasPay existe déjà : on la
        // réutilise (les sessions hébergées n’acceptent pas d’Idempotency-Key).
        let existing;
        try {
          existing = await commandes.obtenir(order.reference);
        } catch (error) {
          console.error("Vérification SasPay impossible :", error);
          return response.status(502).json({
            reference: order.reference,
            message: "Le paiement n’a pas pu être vérifié. Ne relancez pas un nouveau paiement; vérifiez à nouveau le statut."
          });
        }
        if (existing && existing.statut !== "EN_ATTENTE") {
          const result = {
            reference: existing.reference,
            statut: existing.statut,
            message: existing.statut === "SUCCES" ? "Paiement confirmé." : "Cette demande de paiement est terminée."
          };
          if (existing.statut === "SUCCES" && existing.jeton_telechargement) {
            result.lienTelechargement = downloadUrl(config, existing.jeton_telechargement);
          }
          return response.status(200).json(result);
        }
        if (existing?.saspay_checkout_url &&
            String(existing.saspay_transaction_id || "").startsWith(CHECKOUT_PREFIX)) {
          return response.status(200).json({
            ...order,
            statut: "EN_ATTENTE",
            checkout_url: existing.saspay_checkout_url,
            instructions: [],
            message: "Ouverture de la page de paiement SasPay."
          });
        }
        try {
          const payment = await saspay.initiatePayment({
            order: { ...request.commandeValidee, reference: order.reference },
            requestId: order.requestId,
            amount: config.price
          });
          const saved = await commandes.enregistrerPaiementSasPay(order.reference, order.requestId, payment);
          if (!saved) throw new Error("Impossible d’enregistrer la transaction SasPay.");
          return response.status(200).json({
            ...order,
            statut: "EN_ATTENTE",
            checkout_url: payment.checkout_url,
            instructions: payment.instructions || [],
            message: payment.checkout_url
              ? "Ouverture de la page de paiement SasPay."
              : "Demande de paiement envoyée. Validez-la sur votre téléphone."
          });
        } catch (error) {
          console.error("Initialisation SasPay impossible :", error);
          // Refus explicite de SasPay (aucune demande envoyée au téléphone) :
          // message clair, le client peut corriger puis réessayer.
          const motif = error.status >= 400 && error.status < 500 || error.code === "network"
            ? motifDeCreation(error)
            : null;
          if (motif) {
            await commandes.marquerEchec?.(order.reference, motif).catch(markError =>
              console.error("Commande non marquée en échec :", markError.message));
            return response.status(422).json({
              reference: order.reference,
              statut: "ECHEC",
              motif,
              message: MESSAGES_MOTIFS[motif]
            });
          }
          return response.status(502).json({
            reference: order.reference,
            message: "La demande de paiement n’a pas pu être confirmée. Ne relancez pas un nouveau paiement; vérifiez à nouveau le statut."
          });
        }
      }
      return response.status(200).json({
        ...order,
        message: "Paiement de démonstration initié. Aucun argent ne sera débité."
      });
    } catch (error) {
      if (error.code === "IDEMPOTENCY_CONFLICT") {
        return response.status(409).json({ message: error.message });
      }
      return next(error);
    }
  });

  // Simulation ouverte à tous tant que SIMULATION_PAIEMENT n'est pas « non ».
  router.post("/simuler", async (request, response, next) => {
    if (config.simulation !== true) {
      return response.status(404).json({ message: "La simulation du paiement est désactivée." });
    }
    const parsedReference = referenceSchema.safeParse(request.body?.reference);
    if (!parsedReference.success) {
      return response.status(400).json({ message: "Référence de commande invalide." });
    }
    try {
      const order = await commandes.simuler(parsedReference.data);
      if (!order) return response.status(404).json({ message: "Commande introuvable ou déjà payée." });
      return response.set("Cache-Control", "no-store").json({
        reference: order.reference,
        statut: "SUCCES",
        message: "Paiement simulé.",
        lienTelechargement: downloadUrl(config, order.jeton_telechargement)
      });
    } catch (error) {
      return next(error);
    }
  });

  router.get("/statut", async (request, response, next) => {
    const parsedReference = referenceSchema.safeParse(request.query.reference);
    if (!parsedReference.success) {
      return response.status(400).json({ message: "Référence de commande invalide." });
    }

    try {
      const order = await commandes.obtenir(parsedReference.data);
      if (!order) return response.status(404).json({ message: "Commande introuvable." });

      const result = {
        reference: order.reference,
        statut: order.statut,
        message: messageDuStatut(order.statut, order.motif_echec)
      };
      if (order.motif_echec && (order.statut === "ECHEC" || order.statut === "EXPIRE")) {
        result.motif = order.motif_echec;
      }
      if (order.statut === "SUCCES" && order.jeton_telechargement) {
        result.lienTelechargement = downloadUrl(config, order.jeton_telechargement);
      }
      return response.set("Cache-Control", "no-store").json(result);
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
