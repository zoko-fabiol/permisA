/* =====================================================================
   MODULE DE PAIEMENT
   ---------------------------------------------------------------------
   La page appelle uniquement :  Paiement.payer(commande, surChangement)

   commande = { nom, telephone, operateur, montant, devise, produit }

   Chaque fournisseur (« adaptateur ») expose deux fonctions :
     initier(commande) -> { reference, statut, message }
     statut(reference) -> { reference, statut, message, lienTelechargement }

   Statuts possibles : "EN_ATTENTE" | "SUCCES" | "ECHEC" | "EXPIRE"

   Pour brancher SasPay : votre serveur doit répondre à
     POST CONFIG.paiement.saspay.urlInitier   (corps JSON = commande)
     GET  CONFIG.paiement.saspay.urlStatut?reference=XXX
   avec du JSON au format ci-dessus. Le serveur garde la clé secrète,
   appelle l'API SasPay, vérifie le statut auprès du fournisseur et ne renvoie
   lienTelechargement QUE lorsque le paiement est confirmé.
   ===================================================================== */
(function () {
  "use strict";

  function genererReference() {
    const d = new Date();
    const date = d.getFullYear().toString().slice(2) + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0");
    const alea = Math.random().toString(36).slice(2, 7).toUpperCase();
    return "PMA-" + date + "-" + alea;
  }

  /* L’API du serveur est utilisée en mode démo comme en mode SasPay. */
  const api = {
    async initier(commande) {
      const r = await fetch(CONFIG.paiement.saspay.urlInitier, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(commande)
      });
      const resultat = await r.json();
      if (!r.ok) {
        const error = new Error(resultat.message || "Le serveur de paiement ne répond pas (" + r.status + ").");
        error.reference = resultat.reference;
        error.status = r.status;
        throw error;
      }
      return resultat;
    },
    async statut(reference) {
      const r = await fetch(CONFIG.paiement.saspay.urlStatut + "?reference=" + encodeURIComponent(reference), { headers: { "Accept": "application/json" } });
      const resultat = await r.json();
      if (!r.ok) throw new Error(resultat.message || "Vérification impossible (" + r.status + ").");
      return resultat;
    }
  };

  const adaptateurs = { demo: api, saspay: api };

  function pause(ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); }

  /* ---------------- Fonction principale ---------------- */
  async function payer(commande, surChangement) {
    const mode = CONFIG.paiement.mode;
    const a = adaptateurs[mode];
    if (!a) throw new Error("Mode de paiement inconnu : " + mode);
    const init = await a.initier(commande);
    surChangement(init);
    if (init.checkout_url || init.statut !== "EN_ATTENTE") return init;
    return suivre(init.reference, surChangement, a);
  }

  async function suivre(reference, surChangement, adaptateur) {
    const mode = CONFIG.paiement.mode;
    const a = adaptateur || adaptateurs[mode];
    if (!a) throw new Error("Mode de paiement inconnu : " + mode);
    const intervalle = (mode === "demo" ? 1 : CONFIG.paiement.saspay.intervalleVerification) * 1000;
    const maximum = (mode === "demo" ? 60 : CONFIG.paiement.saspay.delaiMaximum) * 1000;
    const debut = Date.now();
    let derniereErreur = null;

    while (Date.now() - debut < maximum) {
      try {
        const resultat = await a.statut(reference);
        derniereErreur = null;
        surChangement(resultat);
        if (resultat.statut !== "EN_ATTENTE") return resultat;
      } catch (e) {
        derniereErreur = e;
      }
      await pause(intervalle);
    }

    const message = derniereErreur
      ? "La vérification est temporairement indisponible. Ne relancez pas le paiement : vérifiez à nouveau son statut."
      : "Le paiement est toujours en attente. Ne relancez pas le paiement : vérifiez à nouveau son statut.";
    const fin = { reference: reference, statut: "EXPIRE", message: message };
    surChangement(fin);
    return fin;
  }

  window.Paiement = {
    payer: payer,
    suivre: function (reference, surChangement) { return suivre(reference, surChangement); },
    estDemo: function () { return CONFIG.paiement.mode === "demo"; },
    referenceTest: genererReference
  };
})();
